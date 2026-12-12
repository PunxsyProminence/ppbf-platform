import { addDays, buildRetestPairs, type RetestInput } from './retestTraining';

// ADAPT-1 (CAP-D-009): the pure pairing. The route test pins the gate and the reads.

function r(day: string, value: number, extra: Partial<RetestInput> = {}): RetestInput {
  return {
    protocol_id: 'ppbf-jump-cmj-height', test_name: 'Countermovement jump height', kind: 'jump', side: 'none', unit: 'cm',
    administered_on: day, value, shuttle: null, method: null, recorded_at: `${day}T15:00:00.000Z`, order_id: `asm-${day}-${value}`, ...extra,
  };
}

test('addDays crosses months, years and a leap day', () => {
  expect(addDays('2026-10-31', 1)).toBe('2026-11-01');
  expect(addDays('2027-01-01', -1)).toBe('2026-12-31');
  expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
});

test('two results on one day pair in recorded order, with no days between', () => {
  const [group] = buildRetestPairs([
    r('2026-10-01', 31, { recorded_at: '2026-10-01T16:00:00.000Z' }),
    r('2026-10-01', 29, { recorded_at: '2026-10-01T15:00:00.000Z' }),
  ]);
  expect(group.pairs).toHaveLength(1);
  expect(group.pairs[0].earlier.value).toBe(29);
  expect(group.pairs[0].difference).toEqual({ kind: 'more', amount: 2 });
  expect(group.windows).toEqual([null]);
});

test('the window runs from the day after the earlier test to the day before the later one', () => {
  const [group] = buildRetestPairs([r('2026-10-30', 29), r('2026-11-02', 28.5)]);
  expect(group.windows).toEqual([['2026-10-31', '2026-11-01']]);
  expect(group.pairs[0].difference).toEqual({ kind: 'less', amount: 0.5 });
});

test('a time is "less" when lower, and differences round to hundredths with no threshold', () => {
  const [group] = buildRetestPairs([
    r('2026-10-01', 2.104, { protocol_id: 'ppbf-sprint-10m', kind: 'timed', unit: 's', method: 'stopwatch' }),
    r('2026-10-09', 2.041, { protocol_id: 'ppbf-sprint-10m', kind: 'timed', unit: 's', method: 'stopwatch' }),
  ]);
  expect(group.pairs[0].difference).toEqual({ kind: 'less', amount: 0.06 });
});

test('a mobility reading measured another way is not compared', () => {
  const base = { protocol_id: 'ppbf-mobility-hip-ir', test_name: 'Hip', kind: 'mobility' as const, side: 'left' as const, unit: 'deg' };
  const [group] = buildRetestPairs([
    r('2026-10-01', 30, { ...base, method: 'goniometer' }),
    r('2026-10-09', 35, { ...base, method: 'by_eye' }),
  ]);
  expect(group.pairs[0].difference).toEqual({ kind: 'not_compared' });
});

test('a result with no usable date or value is left out rather than paired', () => {
  const [group] = buildRetestPairs([r('2026-10-01', 29), r('', 30), r('2026-10-09', Number.NaN)]);
  expect(group.results).toBe(1);
  expect(group.pairs).toEqual([]);
});

test('a timed result with no recorded method is not compared, as ATHL-1b does', () => {
  const timed = { protocol_id: 'ppbf-sprint-10m', kind: 'timed' as const, unit: 's' };
  const [group] = buildRetestPairs([
    r('2026-10-01', 2.2, { ...timed, method: null }),
    r('2026-10-09', 2.1, { ...timed, method: 'stopwatch' }),
  ]);
  expect(group.pairs[0].difference).toEqual({ kind: 'not_compared' });
});

test.each([
  ['timed', { protocol_id: 'ppbf-sprint-10m', kind: 'timed' as const, unit: 's' }],
  ['mobility', { protocol_id: 'ppbf-mobility-x', kind: 'mobility' as const, unit: 'deg' }],
])('two %s results with no method are shown, never compared', (_k, base) => {
  for (const m of [null, '', '  ']) {
    const [group] = buildRetestPairs([
      r('2026-10-01', 30, { ...base, method: m }),
      r('2026-10-09', 35, { ...base, method: m }),
    ]);
    expect(group.pairs[0].difference).toEqual({ kind: 'not_compared' });
  }
});

test('a later result with no method, and two with the same method, behave as before', () => {
  const timed = { protocol_id: 'ppbf-sprint-10m', kind: 'timed' as const, unit: 's' };
  const [a] = buildRetestPairs([r('2026-10-01', 2.2, { ...timed, method: 'stopwatch' }), r('2026-10-09', 2.1, { ...timed, method: null })]);
  expect(a.pairs[0].difference).toEqual({ kind: 'not_compared' });
  const [b] = buildRetestPairs([r('2026-10-01', 2.2, { ...timed, method: 'stopwatch' }), r('2026-10-09', 2.1, { ...timed, method: 'stopwatch' })]);
  expect(b.pairs[0].difference).toEqual({ kind: 'less', amount: 0.1 });
});

test('two results with the same day and recorded time keep one order, by record', () => {
  const at = '2026-10-01T15:00:00.000Z';
  const pairOf = (rows: RetestInput[]) => buildRetestPairs(rows)[0].pairs[0];
  const a = r('2026-10-01', 29, { recorded_at: at, order_id: 'asm-a' });
  const b = r('2026-10-01', 31, { recorded_at: at, order_id: 'asm-b' });
  expect(pairOf([a, b])).toEqual(pairOf([b, a]));
  expect(pairOf([b, a]).earlier.value).toBe(29);
});
