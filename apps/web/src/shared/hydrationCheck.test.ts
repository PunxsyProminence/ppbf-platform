/**
 * Build item 21 (D20 A, SHADOW D6-D22 two-AI decision of 2026-12-22): the hydration criterion and the method record.
 * Below 1.020 on a refractometer meets it; 1.020 and above does not and starts a 48-hour wait; a reading inside the wait does not count;
 * strip, colour and urinometer readings are kept, labelled, and never meet it; every result carries its method, time and policy version;
 * no result names a condition or a clearance; and nothing outside this module and its value reads it, so no view changes.
 */

import fs from 'node:fs';
import path from 'node:path';

import {
  HYDRATION_CHECK_POLICY_VERSION, HYDRATION_CRITERION, HYDRATION_METHOD_LABELS, HYDRATION_METHODS, checkHydrationReading, type HydrationReading,
} from './hydrationCheck';
import { NUTRITION_SOURCES, nutritionValue } from './nutritionRecoverySources';

const T0 = '2026-12-01T15:00:00Z';
const hoursAfter = (hours: number, from = T0) => new Date(Date.parse(from) + hours * 3600 * 1000).toISOString();
const refractometer = (specificGravity: number | null, testedAt = T0): HydrationReading => ({ method: 'refractometer', specificGravity, testedAt });

describe('the criterion comes from the pinned value', () => {
  it('is below 1.020, a 48-hour retest wait, refractometer only, cut-off from NATA 2011 (S7) and wait from MSHSAA 2025-26 (S9)', () => {
    expect(HYDRATION_CRITERION).toEqual({ specificGravityBelow: 1.02, retestHours: 48, acceptedMethod: 'refractometer', cutoffSource: 'S7', retestSource: 'S9' });
    const value = nutritionValue('HYDRATION_TEST_YOUTH');
    expect(value?.sources).toEqual(['S7', 'S9']);
    const label = (key: string) => NUTRITION_SOURCES.find((source) => source.key === key)?.label ?? '';
    expect(label('S7')).toMatch(/^NATA .*/);
    expect(NUTRITION_SOURCES.find((source) => source.key === 'S7')?.cite).toContain('2011');
    expect(label('S9')).toMatch(/^MSHSAA .*2025-26$/);
  });
});

describe('a refractometer reading', () => {
  it.each([1.019, 1.01, 1.005, 1.0])('%s, below 1.020 with no earlier reading, meets the criterion', (gravity) => {
    const result = checkHydrationReading(refractometer(gravity));
    expect(result).toMatchObject({ outcome: 'below_cutoff', meetsCriterion: true, retestNotBefore: null, lowerConfidence: false });
    expect(result.line).toBe(`Refractometer reading ${gravity.toFixed(3)}: below 1.020, meets this step.`);
  });

  it.each([1.02, 1.0200001, 1.021, 1.025, 1.035])('%s, at or above 1.020, does not, and a retest counts only after 48 hours', (gravity) => {
    const result = checkHydrationReading(refractometer(gravity));
    expect(result).toMatchObject({ outcome: 'at_or_above_cutoff', meetsCriterion: false, retestNotBefore: hoursAfter(48) });
    expect(result.line).toBe(`Refractometer reading ${gravity.toFixed(3)}: not below 1.020; a retest counts after 48 hours.`);
  });

  it('is judged on the same 3-decimal value it shows: 1.0195 and 1.0199 read 1.020 and do not meet it; 1.0194 reads 1.019 and does', () => {
    for (const gravity of [1.0195, 1.0199]) {
      const result = checkHydrationReading(refractometer(gravity));
      expect({ gravity, outcome: result.outcome, specificGravity: result.specificGravity, line: result.line }).toEqual({
        gravity, outcome: 'at_or_above_cutoff', specificGravity: 1.02, line: 'Refractometer reading 1.020: not below 1.020; a retest counts after 48 hours.',
      });
      // The same rounding decides whether an earlier reading starts a wait.
      expect(checkHydrationReading(refractometer(1.01, hoursAfter(1)), [refractometer(gravity)])).toMatchObject({ outcome: 'retest_too_soon' });
    }
    expect(checkHydrationReading(refractometer(1.0194))).toMatchObject({ outcome: 'below_cutoff', specificGravity: 1.019, line: 'Refractometer reading 1.019: below 1.020, meets this step.' });
  });

  it('taken less than 48 hours after one at or above 1.020 does not count, however low it reads', () => {
    const failed = refractometer(1.024);
    for (const hours of [0, 1, 24, 47.99]) {
      const result = checkHydrationReading(refractometer(1.005, hoursAfter(hours)), [failed]);
      expect({ hours, outcome: result.outcome, meets: result.meetsCriterion, retestNotBefore: result.retestNotBefore })
        .toEqual({ hours, outcome: 'retest_too_soon', meets: false, retestNotBefore: hoursAfter(48) });
      expect(result.line).toBe('Refractometer reading 1.005: taken within 48 hours of a reading at 1.020 or above, so it does not count for this step.');
    }
  });

  it('taken 48 hours or more after it is judged on its own number again', () => {
    const failed = refractometer(1.024);
    expect(checkHydrationReading(refractometer(1.015, hoursAfter(48)), [failed])).toMatchObject({ outcome: 'below_cutoff', meetsCriterion: true });
    expect(checkHydrationReading(refractometer(1.015, hoursAfter(72)), [failed])).toMatchObject({ outcome: 'below_cutoff', meetsCriterion: true });
    expect(checkHydrationReading(refractometer(1.022, hoursAfter(48)), [failed])).toMatchObject({ outcome: 'at_or_above_cutoff', retestNotBefore: hoursAfter(96) });
  });

  it('waits for the latest of several failures, and ignores a failure tested after it or a reading that met the criterion', () => {
    const earlier = [refractometer(1.026), refractometer(1.021, hoursAfter(30)), refractometer(1.01, hoursAfter(40)), refractometer(1.03, hoursAfter(60))];
    expect(checkHydrationReading(refractometer(1.01, hoursAfter(50)), earlier)).toMatchObject({ outcome: 'retest_too_soon', retestNotBefore: hoursAfter(78) });
    expect(checkHydrationReading(refractometer(1.01, hoursAfter(-1)), earlier)).toMatchObject({ outcome: 'below_cutoff' });
    expect(checkHydrationReading(refractometer(1.01, hoursAfter(20)), [refractometer(1.012)])).toMatchObject({ outcome: 'below_cutoff' });
  });

  it('with two failures inside the wait, a retest counts after the later one\'s wait, in either order', () => {
    const failures = [refractometer(1.022, hoursAfter(10)), refractometer(1.025, hoursAfter(30))];
    for (const earlier of [failures, [...failures].reverse()]) {
      expect(checkHydrationReading(refractometer(1.01, hoursAfter(40)), earlier)).toMatchObject({ outcome: 'retest_too_soon', retestNotBefore: hoursAfter(78) });
    }
  });

  it('a reading at or above 1.020 inside a wait starts its own: 1.025 at 0 h, then 1.030 at 24 h, so a retest counts at 72 h', () => {
    const first = refractometer(1.025);
    const second = checkHydrationReading(refractometer(1.03, hoursAfter(24)), [first]);
    expect(second).toMatchObject({ outcome: 'retest_too_soon', meetsCriterion: false, retestNotBefore: hoursAfter(72) });
    expect(checkHydrationReading(refractometer(1.01, hoursAfter(50)), [first, refractometer(1.03, hoursAfter(24))])).toMatchObject({ outcome: 'retest_too_soon', retestNotBefore: hoursAfter(72) });
    expect(checkHydrationReading(refractometer(1.01, hoursAfter(72)), [first, refractometer(1.03, hoursAfter(24))])).toMatchObject({ outcome: 'below_cutoff' });
  });

  it('skips a copy of itself in `earlier` (same method, instant and value), but not another reading at the same instant', () => {
    const reading = refractometer(1.025);
    for (const copy of [{ ...reading }, { ...reading, testedAt: '2026-12-01T15:00:00.000+00:00' }, { ...reading, specificGravity: 1.0250001 }]) {
      const result = checkHydrationReading(reading, [copy]);
      expect(result).toMatchObject({ outcome: 'at_or_above_cutoff', retestNotBefore: hoursAfter(48) });
      expect(result.line).toBe('Refractometer reading 1.025: not below 1.020; a retest counts after 48 hours.');
    }
    expect(checkHydrationReading(refractometer(1.01), [refractometer(1.025)])).toMatchObject({ outcome: 'retest_too_soon', meetsCriterion: false });
  });

  it('fails closed: no number, a number below water, not a number, or a time with no zone does not meet it', () => {
    for (const reading of [refractometer(null), refractometer(Number.NaN), refractometer(Number.POSITIVE_INFINITY), refractometer(0.99), refractometer(1.01, '2026-12-01T15:00:00'), refractometer(1.01, 'yesterday')]) {
      expect(checkHydrationReading(reading)).toMatchObject({ outcome: 'unreadable', meetsCriterion: false });
    }
    // A failure whose time cannot be read leaves the wait unknown, so a later low reading does not count, and the line says why.
    const unknown = checkHydrationReading(refractometer(1.005, hoursAfter(100)), [refractometer(1.03, 'not a time')]);
    expect(unknown).toMatchObject({ outcome: 'retest_too_soon', meetsCriterion: false, retestNotBefore: null });
    expect(unknown.line).toBe('Refractometer reading 1.005: an earlier reading at 1.020 or above has no readable time, so the wait cannot be checked; this reading does not count for this step.');
    // With a known failure inside the wait as well, the line names the wait, and when a retest counts is still unknown.
    const both = checkHydrationReading(refractometer(1.005, hoursAfter(1)), [refractometer(1.03, 'not a time'), refractometer(1.024)]);
    expect(both).toMatchObject({ outcome: 'retest_too_soon', retestNotBefore: null });
    expect(both.line).toBe('Refractometer reading 1.005: taken within 48 hours of a reading at 1.020 or above, so it does not count for this step.');
  });

  it('refuses a raw number below 1.000 before rounding: 0.9999, 0.9995 and 0.99995 are unreadable, 1.0000 is read', () => {
    for (const gravity of [0.9999, 0.9995, 0.99995, 0.9994]) {
      expect({ gravity, result: checkHydrationReading(refractometer(gravity)) }).toMatchObject({ gravity, result: { outcome: 'unreadable', meetsCriterion: false, specificGravity: gravity } });
      // Nor does such a number count as a reading elsewhere: as a strip it shows no number.
      expect(checkHydrationReading({ method: 'reagent_strip', specificGravity: gravity, testedAt: T0 }).line).toBe('Reagent strip reading: lower confidence, not accepted for this step (refractometer only).');
    }
    expect(checkHydrationReading(refractometer(1.0))).toMatchObject({ outcome: 'below_cutoff', specificGravity: 1, line: 'Refractometer reading 1.000: below 1.020, meets this step.' });
  });

  it.each([
    ['30 February', '2026-02-30T10:00:00Z'], ['31 April', '2026-04-31T10:00:00Z'], ['month 13', '2026-13-01T10:00:00Z'], ['month 0', '2026-00-10T10:00:00Z'],
    ['day 0', '2026-03-00T10:00:00Z'], ['hour 24 (Date.parse rolls it to the next day)', '2026-12-01T24:00:00Z'], ['hour 25', '2026-12-01T25:00:00Z'], ['minute 60', '2026-12-01T10:60:00Z'], ['second 60', '2026-12-01T10:00:60Z'],
    ['29 February in 2026 (not a leap year)', '2026-02-29T10:00:00Z'], ['29 February in 2100 (not a leap year)', '2100-02-29T10:00:00Z'], ['zone +25:00', '2026-12-01T10:00:00+25:00'],
    ['zone +14:30', '2026-12-01T10:00:00+14:30'], ['zone +15:00', '2026-12-01T10:00:00+15:00'], ['zone -12:30', '2026-12-01T10:00:00-12:30'], ['zone -13:00', '2026-12-01T10:00:00-13:00'],
  ])('an impossible time (%s) is unreadable, never rolled forward', (_name, testedAt) => {
    expect(checkHydrationReading(refractometer(1.01, testedAt))).toMatchObject({ outcome: 'unreadable', meetsCriterion: false });
  });

  it('zone offsets from -12:00 to +14:00 are read', () => {
    for (const testedAt of ['2026-12-01T10:00:00+14:00', '2026-12-01T10:00:00-12:00', '2026-12-01T10:00:00+05:30', '2026-12-01T10:00:00-00:00']) {
      expect({ testedAt, outcome: checkHydrationReading(refractometer(1.01, testedAt)).outcome }).toEqual({ testedAt, outcome: 'below_cutoff' });
    }
  });

  it('29 February in a leap year is a real date', () => {
    expect(checkHydrationReading(refractometer(1.01, '2028-02-29T10:00:00Z'))).toMatchObject({ outcome: 'below_cutoff' });
    expect(checkHydrationReading(refractometer(1.01, '2000-02-29T10:00:00-05:00'))).toMatchObject({ outcome: 'below_cutoff' });
  });

  it('an earlier failure with an impossible date is an unreadable time (the wait cannot be checked), never a reading in the future', () => {
    // Date.parse would roll 30 February 2026 to 2 March, 31 April to 1 May and 24:00 to the next day, after these readings, and the failure would be ignored.
    for (const [failedAt, readAt] of [['2026-02-30T10:00:00Z', '2026-03-01T12:00:00Z'], ['2026-04-31T10:00:00Z', '2026-04-30T23:00:00Z'], ['2026-02-29T10:00:00Z', '2026-02-28T23:00:00Z'], ['2026-12-01T24:00:00Z', '2026-12-01T23:30:00Z']]) {
      const result = checkHydrationReading(refractometer(1.01, readAt), [refractometer(1.03, failedAt)]);
      expect({ failedAt, outcome: result.outcome, meets: result.meetsCriterion, retestNotBefore: result.retestNotBefore }).toEqual({ failedAt, outcome: 'retest_too_soon', meets: false, retestNotBefore: null });
      expect(result.line).toBe('Refractometer reading 1.010: an earlier reading at 1.020 or above has no readable time, so the wait cannot be checked; this reading does not count for this step.');
    }
  });
});

describe('strip, colour and urinometer readings', () => {
  it.each([1.0, 1.005, 1.015, 1.019, 1.03])('a reagent strip reading %s is kept, labelled lower confidence, and never meets the criterion', (gravity) => {
    const result = checkHydrationReading({ method: 'reagent_strip', specificGravity: gravity, testedAt: T0 });
    expect(result).toMatchObject({ outcome: 'method_not_accepted', meetsCriterion: false, lowerConfidence: true, specificGravity: gravity, methodLabel: 'Reagent strip' });
    expect(result.line).toBe(`Reagent strip reading ${gravity.toFixed(3)}: lower confidence, not accepted for this step (refractometer only).`);
  });

  it('a urine colour reading (no number) is kept, labelled lower confidence, and never meets the criterion', () => {
    const result = checkHydrationReading({ method: 'urine_colour', specificGravity: null, testedAt: T0 });
    expect(result).toMatchObject({ outcome: 'method_not_accepted', meetsCriterion: false, lowerConfidence: true, specificGravity: null });
    expect(result.line).toBe('Urine colour reading: lower confidence, not accepted for this step (refractometer only).');
    expect(result.colourObservation).toBeNull();
  });

  it.each([[3, 3], [1, 1], [8, 8], ['5', 5], ['  8 ', 8]])('a urine colour reading on the chart (%p) keeps the colour as recorded, shows the point, and never meets the criterion', (observation, point) => {
    const result = checkHydrationReading({ method: 'urine_colour', specificGravity: null, testedAt: T0, colourObservation: observation });
    expect(result).toMatchObject({ outcome: 'method_not_accepted', meetsCriterion: false, lowerConfidence: true, colourObservation: observation });
    expect(result.line).toBe(`Urine colour reading, recorded as ${point}: lower confidence, not accepted for this step (refractometer only).`);
  });

  const FALLBACK = 'Urine colour reading: lower confidence, not accepted for this step (refractometer only).';
  it.each([
    ['a label', 'pale yellow'], ['clearance words', 'cleared'], ['condition words', 'hydrated, cleared to compete'], ['a newline', '3\nCleared to spar'],
    ['a newline only after the digit', '3\n'], ['HTML-ish text', '<b>cleared</b><script>alert(1)</script>'], ['a very long string', 'cleared '.repeat(2000)],
    ['a number off the chart', 0], ['a number off the chart', 9], ['a fraction', 3.5], ['a negative', -1], ['not a number', Number.NaN], ['two digits', '10'],
    ['a digit with words', '3 (pale)'], ['a Roman numeral', 'iii'], ['an empty string', ''],
  ])('a urine colour recorded as %s is kept exactly as given, but the line echoes none of it', (_name, observation) => {
    const result = checkHydrationReading({ method: 'urine_colour', specificGravity: null, testedAt: T0, colourObservation: observation });
    expect(Object.is(result.colourObservation, observation)).toBe(true);
    expect(result).toMatchObject({ outcome: 'method_not_accepted', meetsCriterion: false, lowerConfidence: true, line: FALLBACK });
    expect(result.line).not.toMatch(/clear|hydrated|<|\n/i);
  });

  it('a recorded colour never changes a refractometer verdict', () => {
    for (const colourObservation of [1, 8, 'dark', null, undefined]) {
      for (const gravity of [1.01, 1.025]) {
        const withColour = checkHydrationReading({ ...refractometer(gravity), colourObservation });
        const { colourObservation: kept, ...rest } = withColour;
        const { colourObservation: none, ...plain } = checkHydrationReading(refractometer(gravity));
        expect({ colourObservation, gravity, rest }).toEqual({ colourObservation, gravity, rest: plain });
        expect({ kept, none }).toEqual({ kept: colourObservation ?? null, none: null });
      }
    }
  });

  it('a urinometer reading is kept and never meets the criterion (refractometer only); D20 does not label it lower confidence', () => {
    const result = checkHydrationReading({ method: 'urinometer', specificGravity: 1.01, testedAt: T0 });
    expect(result).toMatchObject({ outcome: 'method_not_accepted', meetsCriterion: false, lowerConfidence: false });
    expect(result.line).toBe('Urinometer reading 1.010: not accepted for this step (refractometer only).');
  });

  it('a strip reading at or above 1.020 starts no wait: it is not a result for this step either way', () => {
    const strip: HydrationReading = { method: 'reagent_strip', specificGravity: 1.03, testedAt: T0 };
    expect(checkHydrationReading(refractometer(1.01, hoursAfter(1)), [strip])).toMatchObject({ outcome: 'below_cutoff', meetsCriterion: true });
  });

  it.each(['toString', '__proto__', 'constructor', 'hasOwnProperty', 'valueOf'])('a method named %s is an unknown method: no built-in text reaches the line', (method) => {
    const result = checkHydrationReading({ method: method as never, specificGravity: 1.01, testedAt: T0 });
    expect(result).toMatchObject({ outcome: 'method_not_accepted', meetsCriterion: false, lowerConfidence: false, methodLabel: 'Unknown method' });
    expect(result.line).toBe('Unknown method reading 1.010: not accepted for this step (refractometer only).');
    expect(result.line).not.toMatch(/function|\[object|native code/);
  });

  it('an unknown method never meets the criterion', () => {
    const result = checkHydrationReading({ method: 'dipstick' as never, specificGravity: 1.01, testedAt: T0 });
    expect(result).toMatchObject({ outcome: 'method_not_accepted', meetsCriterion: false });
  });
});

describe('every result is a record a coach can read', () => {
  const samples: HydrationReading[] = [
    refractometer(1.01), refractometer(1.02), refractometer(null),
    ...HYDRATION_METHODS.filter((m) => m !== 'refractometer').map((method) => ({ method, specificGravity: method === 'urine_colour' ? null : 1.01, testedAt: T0 })),
  ];
  const results = [...samples.map((reading) => checkHydrationReading(reading)), checkHydrationReading(refractometer(1.01, hoursAfter(2)), [refractometer(1.03)])];

  it('keeps the method, its label, the reading, the time and the source-policy version', () => {
    expect(HYDRATION_CHECK_POLICY_VERSION).toBe('hydration-check-d20-2026-12-22');
    for (const [index, result] of results.slice(0, samples.length).entries()) {
      expect(result).toMatchObject({
        method: samples[index].method, methodLabel: HYDRATION_METHOD_LABELS[samples[index].method], specificGravity: samples[index].specificGravity,
        testedAt: samples[index].testedAt, colourObservation: null, policyVersion: HYDRATION_CHECK_POLICY_VERSION,
      });
    }
    expect(new Set(results.map((result) => result.outcome))).toEqual(new Set(['below_cutoff', 'at_or_above_cutoff', 'unreadable', 'method_not_accepted', 'retest_too_soon']));
  });

  it('only a refractometer reading below 1.020 outside a wait meets the criterion', () => {
    expect(results.filter((result) => result.meetsCriterion).map((result) => [result.method, result.outcome])).toEqual([['refractometer', 'below_cutoff']]);
  });

  it('never calls a reading a clearance and never names a condition', () => {
    for (const result of results) {
      expect({ line: result.line }).not.toEqual({ line: expect.stringMatching(/clear|dehydrat|\bhydrated\b|euhydrat|safe to/i) });
      expect(Object.keys(result).filter((key) => /clear|pass/i.test(key))).toEqual([]);
    }
  });
});

describe('no view changes: nothing outside the value module and this module reads the hydration criterion', () => {
  const REPO_ROOT = path.resolve(__dirname, '../../../..');
  const SKIPPED = new Set(['node_modules', '.next', 'coverage', 'dist', 'build', 'out', 'test-results', 'playwright-report']);
  const SOURCE = /\.(?:[cm]?[jt]sx?|sql|ps1|py|sh|ya?ml)$/;
  const NAMES = /\bhydrationCheck\b|HYDRATION_TEST_YOUTH|HYDRATION_CRITERION|checkHydrationReading/;
  const ALLOWED = new Set([
    'apps/web/src/shared/hydrationCheck.ts',
    'apps/web/src/shared/hydrationCheck.test.ts',
    'apps/web/src/shared/nutritionRecoverySources.ts',
    'apps/web/src/shared/nutritionRecoverySources.test.ts',
  ]);

  function walk(dir: string, out: string[] = []): string[] {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) { if (!SKIPPED.has(entry.name)) walk(path.join(dir, entry.name), out); } else if (SOURCE.test(entry.name)) out.push(path.join(dir, entry.name));
    }
    return out;
  }

  it('no route, screen, job or migration (athlete, parent or coach) names it', () => {
    const naming = ['apps', 'packages', 'scripts', 'infra', '.github']
      .map((root) => path.join(REPO_ROOT, root))
      .filter((dir) => fs.existsSync(dir))
      .flatMap((dir) => walk(dir))
      .map((file) => path.relative(REPO_ROOT, file).split(path.sep).join('/'))
      .filter((file) => NAMES.test(fs.readFileSync(path.join(REPO_ROOT, file), 'utf8')));
    expect(naming.filter((file) => !ALLOWED.has(file))).toEqual([]);
    expect([...ALLOWED].filter((file) => !naming.includes(file))).toEqual([]);
  });
});
