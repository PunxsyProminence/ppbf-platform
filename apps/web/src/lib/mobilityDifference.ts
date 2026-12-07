/*
 * The left/right difference in one athlete's mobility readings (lane PHYS-1b,
 * CAP-D-020 "Asymmetry/imbalance"). Pure: no I/O, client-safe, deterministic.
 *
 * For each test and test date, the latest-saved left reading and the
 * latest-saved right reading are put side by side. Same unit: both numbers,
 * the absolute difference in that unit (one decimal) and which side reads
 * more, with each side's method when the two differ ("how it was measured" is
 * test context). Different units: not compared. One side only: nothing shown.
 * A reading without a finite value, a unit or a save time is left out.
 *
 * Owner requirements (PRODUCT_CAPABILITIES.json, domain D): "Asymmetry is
 * information to investigate"; "Some asymmetry may be normal or useful". So
 * there is no percentage, threshold, score, flag or ordering by size here,
 * and nothing that reads a difference as good or bad.
 */

export interface SidedReading {
  assessment_id: string;
  protocol_id: string;
  test_name: string;
  test_active: boolean;
  administered_on: string;
  side: 'left' | 'right' | 'none';
  value: number;
  unit: string;
  method: string;
  /** ISO time the reading was saved; the latest per side wins. */
  recorded_at: string;
}

export type LeftRightLine =
  | {
      kind: 'compared';
      administered_on: string;
      unit: string;
      left: number;
      right: number;
      /** Absolute, in `unit`, one decimal. */
      difference: number;
      reads_more: 'left' | 'right' | 'same';
      /** Each side's method, only when the two sides were measured differently. */
      methods: { left: string; right: string } | null;
    }
  | { kind: 'different_units'; administered_on: string; left: number; left_unit: string; right: number; right_unit: string };

export interface LeftRightForTest {
  protocol_id: string;
  test_name: string;
  test_active: boolean;
  /** Newest test date first. */
  lines: LeftRightLine[];
}

/** True when `a` was saved after `b` (ties broken by id, so the answer never depends on input order). */
function savedLater(a: SidedReading, b: SidedReading): boolean {
  if (a.recorded_at !== b.recorded_at) return a.recorded_at > b.recorded_at;
  return a.assessment_id > b.assessment_id;
}

export function leftRightDifferences(readings: readonly SidedReading[]): LeftRightForTest[] {
  const pairs = new Map<string, { protocol_id: string; test_name: string; test_active: boolean; date: string; left?: SidedReading; right?: SidedReading }>();
  for (const r of readings) {
    if (r.side !== 'left' && r.side !== 'right') continue;
    if (!Number.isFinite(r.value) || !r.unit || typeof r.recorded_at !== 'string' || !r.recorded_at) continue;
    const key = `${r.protocol_id}\u0000${r.administered_on}`;
    const pair = pairs.get(key) ?? { protocol_id: r.protocol_id, test_name: r.test_name, test_active: r.test_active, date: r.administered_on };
    const held = pair[r.side];
    if (!held || savedLater(r, held)) pair[r.side] = r;
    pairs.set(key, pair);
  }

  const byTest = new Map<string, LeftRightForTest>();
  for (const { protocol_id, test_name, test_active, date, left, right } of pairs.values()) {
    if (!left || !right) continue;
    const difference = Math.round(Math.abs(left.value - right.value) * 10) / 10;
    const line: LeftRightLine = left.unit !== right.unit
      ? { kind: 'different_units', administered_on: date, left: left.value, left_unit: left.unit, right: right.value, right_unit: right.unit }
      : {
          kind: 'compared',
          administered_on: date,
          unit: left.unit,
          left: left.value,
          right: right.value,
          difference,
          // From the rounded difference, so a line never says one side "reads 0 more".
          reads_more: difference === 0 ? 'same' : left.value > right.value ? 'left' : 'right',
          methods: left.method === right.method ? null : { left: left.method, right: right.method },
        };
    const test = byTest.get(protocol_id) ?? { protocol_id, test_name, test_active, lines: [] };
    test.lines.push(line);
    byTest.set(protocol_id, test);
  }

  const tests = [...byTest.values()];
  for (const test of tests) {
    test.lines.sort((a, b) => (a.administered_on < b.administered_on ? 1 : a.administered_on > b.administered_on ? -1 : 0));
  }
  return tests.sort((a, b) => a.test_name.localeCompare(b.test_name, 'en') || (a.protocol_id < b.protocol_id ? -1 : 1));
}
