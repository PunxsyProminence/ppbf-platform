import { timedTestChanges, type TimedReading } from './timedTestChange';

let n = 0;
function reading(protocol_id: string, administered_on: string, value: number, method = 'phone_app', side: 'left' | 'right' | 'none' = 'none'): TimedReading {
  n += 1;
  return { assessment_id: `a${n}`, protocol_id, administered_on, recorded_at: `2026-12-09T10:00:0${n % 10}.000Z`, value, timing: { method, side, best_of: 3 } };
}

const ORDER = ['ppbf-sprint-10m', 'ppbf-cod-505-5m', 'ppbf-shuttle-4x10m'];

describe('timedTestChanges', () => {
  test('each time sits beside the one just before it, as less, more or the same, in seconds', () => {
    const groups = timedTestChanges([
      reading('ppbf-sprint-10m', '2026-10-01', 2.2),
      reading('ppbf-sprint-10m', '2026-12-01', 2.14),
      reading('ppbf-sprint-10m', '2026-11-01', 2.14),
    ], ORDER);
    expect(groups).toHaveLength(1);
    expect(groups[0].lines.map((l) => [l.reading.administered_on, l.change])).toEqual([
      ['2026-12-01', { kind: 'same', previous_on: '2026-11-01' }],
      ['2026-11-01', { kind: 'less', amount: 0.06, previous_on: '2026-10-01' }],
      ['2026-10-01', { kind: 'first' }],
    ]);
  });

  test('a longer time reads "more"; the amount is rounded to hundredths, never a percentage', () => {
    const [group] = timedTestChanges([
      reading('ppbf-shuttle-4x10m', '2026-10-01', 11.1),
      reading('ppbf-shuttle-4x10m', '2026-11-01', 11.333),
    ], ORDER);
    expect(group.lines[0].change).toEqual({ kind: 'more', amount: 0.23, previous_on: '2026-10-01' });
  });

  test('a time taken another way than the one before it is not compared', () => {
    const [group] = timedTestChanges([
      reading('ppbf-sprint-10m', '2026-10-01', 2.0, 'stopwatch'),
      reading('ppbf-sprint-10m', '2026-11-01', 2.3, 'phone_app'),
    ], ORDER);
    expect(group.lines[0].change).toEqual({ kind: 'different_method', previous_on: '2026-10-01', previous_method: 'stopwatch' });
  });

  test('the 505 turning feet are never compared with each other, and tests never with each other', () => {
    const groups = timedTestChanges([
      reading('ppbf-cod-505-5m', '2026-11-01', 2.5, 'phone_app', 'left'),
      reading('ppbf-cod-505-5m', '2026-11-01', 2.4, 'phone_app', 'right'),
      reading('ppbf-sprint-10m', '2026-11-01', 2.1),
    ], ORDER);
    expect(groups.map((g) => [g.protocol_id, g.side, g.lines.map((l) => l.change.kind)])).toEqual([
      ['ppbf-sprint-10m', 'none', ['first']],
      ['ppbf-cod-505-5m', 'left', ['first']],
      ['ppbf-cod-505-5m', 'right', ['first']],
    ]);
  });

  test('two times on one date are ordered by when they were saved', () => {
    const early = { ...reading('ppbf-sprint-10m', '2026-11-01', 2.3), recorded_at: '2026-11-01T10:00:00.000Z' };
    const late = { ...reading('ppbf-sprint-10m', '2026-11-01', 2.2), recorded_at: '2026-11-01T11:00:00.000Z' };
    const [group] = timedTestChanges([late, early], ORDER);
    expect(group.lines.map((l) => l.reading.assessment_id)).toEqual([late.assessment_id, early.assessment_id]);
    expect(group.lines[0].change).toEqual({ kind: 'less', amount: 0.1, previous_on: '2026-11-01' });
  });

  test('a protocol outside the given list is left out', () => {
    expect(timedTestChanges([reading('ppbf-jump-cmj-height', '2026-11-01', 40)], ORDER)).toEqual([]);
  });

  const noMethod = (id: string, on: string, value: number, method: unknown) => {
    const r = reading('ppbf-sprint-10m', on, value);
    return { ...r, assessment_id: id, timing: { ...r.timing, method } as unknown as TimedReading['timing'] };
  };

  test.each([['empty', ''], ['blank', '  '], ['missing', undefined], ['null', null]])(
    'two results with a %s method are shown, never compared', (_n, m) => {
      const [group] = timedTestChanges([noMethod('x1', '2026-10-01', 2.5, m), noMethod('x2', '2026-11-01', 2.1, m)], ORDER);
      expect(group.lines[0].change).toEqual({ kind: 'no_method', previous_on: '2026-10-01' });
    });

  test('one result with no method, either way round, is not compared', () => {
    const [a] = timedTestChanges([noMethod('x1', '2026-10-01', 2.5, ''), reading('ppbf-sprint-10m', '2026-11-01', 2.1)], ORDER);
    expect(a.lines[0].change.kind).toBe('no_method');
    const [b] = timedTestChanges([reading('ppbf-sprint-10m', '2026-10-01', 2.5), noMethod('x2', '2026-11-01', 2.1, undefined)], ORDER);
    expect(b.lines[0].change.kind).toBe('no_method');
  });
});
