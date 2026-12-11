/*
 * ATHL-1 (CAP-D-005; docs/current/ATHL1_PLAN.md): one athlete's timed-test readings, each beside
 * the reading just before it of the same test and the same turning foot. Pure; no I/O.
 *
 * The difference is stated as it is, in seconds, "less" or "more": never faster, better,
 * improved or worse, and with no threshold, because no smallest real change is established for
 * these tests here. Times taken two different ways are not compared: hand-timed and electronic
 * times differ and no correction between them was possible (J Strength Cond Res 2008,
 * 22(6):1969-1976). Jason's Q3 = A: no figure joins two tests.
 */

export interface TimedReading {
  assessment_id: string;
  protocol_id: string;
  administered_on: string;
  recorded_at: string;
  value: number;
  timing: { method: string; side: 'left' | 'right' | 'none'; best_of: number };
}

export type TimedChange =
  | { kind: 'first' }
  | { kind: 'no_method'; previous_on: string }
  | { kind: 'different_method'; previous_on: string; previous_method: string }
  | { kind: 'same'; previous_on: string }
  | { kind: 'less' | 'more'; amount: number; previous_on: string };

export interface TimedLine<R extends TimedReading = TimedReading> {
  reading: R;
  change: TimedChange;
}

export interface TimedGroup<R extends TimedReading = TimedReading> {
  protocol_id: string;
  side: 'left' | 'right' | 'none';
  /** Newest first. */
  lines: TimedLine<R>[];
}

/** A result with no method (missing or blank, as in old records) is shown, never compared. */
const hasMethod = (r: TimedReading) => typeof r.timing?.method === 'string' && r.timing.method.trim() !== '';

const newestFirst = (a: TimedReading, b: TimedReading) =>
  b.administered_on.localeCompare(a.administered_on) || b.recorded_at.localeCompare(a.recorded_at);

/** Groups by test, then turning foot (left, right, none), in the order the tests are given. */
export function timedTestChanges<R extends TimedReading>(readings: readonly R[], protocolOrder: readonly string[]): TimedGroup<R>[] {
  const groups: TimedGroup<R>[] = [];
  for (const protocolId of protocolOrder) {
    for (const side of ['left', 'right', 'none'] as const) {
      const rows = readings.filter((r) => r.protocol_id === protocolId && r.timing.side === side).sort(newestFirst);
      if (rows.length === 0) continue;
      groups.push({
        protocol_id: protocolId,
        side,
        lines: rows.map((reading, index) => {
          const previous = rows[index + 1];
          if (!previous) return { reading, change: { kind: 'first' } };
          if (!hasMethod(previous) || !hasMethod(reading)) {
            return { reading, change: { kind: 'no_method', previous_on: previous.administered_on } };
          }
          if (previous.timing.method !== reading.timing.method) {
            return {
              reading,
              change: { kind: 'different_method', previous_on: previous.administered_on, previous_method: previous.timing.method },
            };
          }
          const amount = Math.round(Math.abs(reading.value - previous.value) * 100) / 100;
          if (amount === 0) return { reading, change: { kind: 'same', previous_on: previous.administered_on } };
          return {
            reading,
            change: { kind: reading.value < previous.value ? 'less' : 'more', amount, previous_on: previous.administered_on },
          };
        }),
      });
    }
  }
  return groups;
}
