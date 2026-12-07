/*
 * PHYS-1b named pass/fail test: the left/right difference (CAP-D-020).
 * Pinned: pairing by test, date and unit; the latest-saved reading per side;
 * one side only gives nothing; different units are not compared; the output
 * carries no percentage, threshold, score or label, and is not ordered by size.
 */

import { leftRightDifferences, type SidedReading } from './mobilityDifference';

let seq = 0;
function reading(over: Partial<SidedReading>): SidedReading {
  seq += 1;
  return {
    assessment_id: `a${String(seq).padStart(3, '0')}`,
    protocol_id: 'ppbf-mobility-hip-ir',
    test_name: 'Hip internal rotation (lying face down)',
    test_active: true,
    administered_on: '2026-12-01',
    side: 'left',
    value: 38,
    unit: 'deg',
    method: 'goniometer',
    recorded_at: '2026-12-01T17:00:00.000Z',
    ...over,
  };
}

test('a left and a right on the same test and date: both numbers, the absolute difference and the side that reads more', () => {
  expect(leftRightDifferences([
    reading({ side: 'left', value: 38 }),
    reading({ side: 'right', value: 32 }),
  ])).toEqual([{
    protocol_id: 'ppbf-mobility-hip-ir',
    test_name: 'Hip internal rotation (lying face down)',
    test_active: true,
    lines: [{ kind: 'compared', administered_on: '2026-12-01', unit: 'deg', left: 38, right: 32, difference: 6, reads_more: 'left', methods: null }],
  }]);
});

test('right reads more, one decimal, no float noise; equal sides read the same', () => {
  const [test] = leftRightDifferences([
    reading({ side: 'left', value: 32.1, administered_on: '2026-12-02' }),
    reading({ side: 'right', value: 38.3, administered_on: '2026-12-02' }),
    reading({ side: 'left', value: 35, administered_on: '2026-12-03' }),
    reading({ side: 'right', value: 35, administered_on: '2026-12-03' }),
  ]);
  expect(test.lines).toEqual([
    { kind: 'compared', administered_on: '2026-12-03', unit: 'deg', left: 35, right: 35, difference: 0, reads_more: 'same', methods: null },
    { kind: 'compared', administered_on: '2026-12-02', unit: 'deg', left: 32.1, right: 38.3, difference: 6.2, reads_more: 'right', methods: null },
  ]);
});

test('the latest-saved reading per side wins, whatever the input order; ties go by id', () => {
  const early = reading({ side: 'left', value: 30, recorded_at: '2026-12-01T17:00:00.000Z' });
  const late = reading({ side: 'left', value: 40, recorded_at: '2026-12-01T18:00:00.000Z' });
  const right = reading({ side: 'right', value: 36 });
  const tieA = reading({ side: 'right', value: 31, recorded_at: '2026-12-01T19:00:00.000Z', assessment_id: 'b1' });
  const tieB = reading({ side: 'right', value: 33, recorded_at: '2026-12-01T19:00:00.000Z', assessment_id: 'b2' });
  for (const input of [[early, late, right, tieA, tieB], [tieB, tieA, right, late, early]]) {
    expect(leftRightDifferences(input)[0].lines).toEqual([
      { kind: 'compared', administered_on: '2026-12-01', unit: 'deg', left: 40, right: 33, difference: 7, reads_more: 'left', methods: null },
    ]);
  }
});

test('one side only, or no side, gives no line; a test with no pair is left out', () => {
  expect(leftRightDifferences([
    reading({ side: 'left', value: 38, administered_on: '2026-12-01' }),
    reading({ side: 'right', value: 36, administered_on: '2026-12-02' }),
    reading({ protocol_id: 'ppbf-mobility-c-1', test_name: 'Wrist', side: 'none', value: 70 }),
  ])).toEqual([]);
});

test('different units on one date are not compared, and keep both readings', () => {
  expect(leftRightDifferences([
    reading({ protocol_id: 'ppbf-mobility-knee-to-wall', test_name: 'Knee-to-wall (ankle)', side: 'left', value: 9, unit: 'cm' }),
    reading({ protocol_id: 'ppbf-mobility-knee-to-wall', test_name: 'Knee-to-wall (ankle)', side: 'right', value: 40, unit: 'deg' }),
  ])[0].lines).toEqual([
    { kind: 'different_units', administered_on: '2026-12-01', left: 9, left_unit: 'cm', right: 40, right_unit: 'deg' },
  ]);
});

test('pairs never cross tests or dates; tests come by name and dates newest first, never by the size of the difference', () => {
  // Built so that size order differs from both: the older date and the later-named test carry the larger differences.
  const out = leftRightDifferences([
    reading({ protocol_id: 'ppbf-mobility-shoulder-er', test_name: 'Shoulder external rotation (lying on back)', side: 'left', value: 90 }),
    reading({ protocol_id: 'ppbf-mobility-hip-ir', side: 'right', value: 30 }),
    reading({ protocol_id: 'ppbf-mobility-shoulder-er', test_name: 'Shoulder external rotation (lying on back)', side: 'right', value: 50 }),
    reading({ protocol_id: 'ppbf-mobility-hip-ir', side: 'left', value: 31 }),
    reading({ protocol_id: 'ppbf-mobility-hip-ir', side: 'left', value: 45, administered_on: '2026-11-01' }),
    reading({ protocol_id: 'ppbf-mobility-hip-ir', side: 'right', value: 30, administered_on: '2026-11-01' }),
    reading({ protocol_id: 'ppbf-mobility-trunk-rotation', test_name: 'Seated trunk rotation', side: 'left', value: 45.5 }),
    reading({ protocol_id: 'ppbf-mobility-trunk-rotation', test_name: 'Seated trunk rotation', side: 'right', value: 45 }),
  ]);
  // By name: Hip, Seated, Shoulder. By size smallest first: Seated, Hip, Shoulder; largest first: Shoulder, Hip, Seated.
  expect(out.map((t) => [t.protocol_id, t.lines.map((l) => [l.administered_on, l.kind === 'compared' ? l.difference : null])])).toEqual([
    ['ppbf-mobility-hip-ir', [['2026-12-01', 1], ['2026-11-01', 15]]],
    ['ppbf-mobility-trunk-rotation', [['2026-12-01', 0.5]]],
    ['ppbf-mobility-shoulder-er', [['2026-12-01', 40]]],
  ]);
});

test('the output carries only readings, the difference and the side: no percentage, threshold, score or label', () => {
  const out = leftRightDifferences([reading({ side: 'left', value: 60 }), reading({ side: 'right', value: 20 })]);
  expect(Object.keys(out[0].lines[0]).sort()).toEqual(['administered_on', 'difference', 'kind', 'left', 'methods', 'reads_more', 'right', 'unit']);
  expect(JSON.stringify(out)).not.toMatch(/percent|%|ratio|threshold|flag|score|risk|normal|abnormal|good|bad|poor|warn/i);
});

test('the input is not changed', () => {
  const input = [reading({ side: 'right', value: 1 }), reading({ side: 'left', value: 2 })];
  const copy = JSON.parse(JSON.stringify(input));
  leftRightDifferences(input);
  expect(input).toEqual(copy);
});

test('each side\'s method is named only when the two sides were measured differently', () => {
  const [test] = leftRightDifferences([
    reading({ side: 'left', value: 40, method: 'goniometer' }),
    reading({ side: 'right', value: 34, method: 'phone_angle_app' }),
  ]);
  expect(test.lines[0]).toMatchObject({ kind: 'compared', difference: 6, methods: { left: 'goniometer', right: 'phone_angle_app' } });
});

test('a test taken off the list keeps its pairs and says so', () => {
  const [test] = leftRightDifferences([reading({ side: 'left', test_active: false }), reading({ side: 'right', test_active: false })]);
  expect(test.test_active).toBe(false);
});

test('a reading without a finite value, a unit or a save time is left out, never shown as a number', () => {
  const bad = [
    reading({ side: 'left', value: null as unknown as number }),
    reading({ side: 'left', value: Number.NaN }),
    reading({ side: 'left', value: 50, unit: '' }),
    reading({ side: 'left', value: 50, recorded_at: undefined as unknown as string }),
  ];
  for (const b of bad) expect(leftRightDifferences([b, reading({ side: 'right', value: 32 })])).toEqual([]);
  // A bad later row never displaces a good earlier one.
  expect(leftRightDifferences([
    reading({ side: 'left', value: 38, recorded_at: '2026-12-01T17:00:00.000Z' }),
    reading({ side: 'left', value: Number.NaN, recorded_at: '2026-12-01T18:00:00.000Z' }),
    reading({ side: 'right', value: 32 }),
  ])[0].lines[0]).toMatchObject({ left: 38, difference: 6, reads_more: 'left' });
});

test('which side reads more follows the rounded difference: never "reads 0 more"', () => {
  expect(leftRightDifferences([reading({ side: 'left', value: 38.04 }), reading({ side: 'right', value: 38 })])[0].lines[0])
    .toMatchObject({ difference: 0, reads_more: 'same' });
});
