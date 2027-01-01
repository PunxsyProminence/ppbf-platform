/**
 * The episode (improvementEpisodes.ts): what its golden file cannot say by itself. The golden suite holds every rule to
 * a written reason; this holds the phases a rule picks, that the answer does not depend on the order executions come in,
 * that a session on two days leaves an episode it does not refuse as it would be wherever the session fell, and that
 * only its named readers import the module (slice 8's read of the readings around each piece of work is the first).
 */

import fs from 'node:fs';
import path from 'node:path';

import { ADHERENCE_STATES } from './interventionExecutions';
import {
  assertEpisodeRules,
  buildEpisodes,
  DELIVERED_ADHERENCE,
  UNDELIVERED_ADHERENCE,
  type EpisodeExecution,
  type EpisodeInput,
  type EpisodeRules,
  type RecordedOption,
} from './improvementEpisodes';

const D = (n: number): string => new Date(Date.UTC(2026, 3, 1 + n)).toISOString().slice(0, 10);
const range = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const A: RecordedOption = { kind: 'drill', lineage: 'drill-a', version: 1, demandLevel: 'B' };
const B: RecordedOption = { kind: 'workout', lineage: 'template-b', version: 2, demandLevel: null };
const STRICT: EpisodeRules = { rule2: { version: 'strict' }, afterWithinDays: null };
const work = (over: Partial<EpisodeExecution> = {}): EpisodeExecution => ({
  id: 'e1', adherence: 'delivered_as_planned', startDay: null, option: A, recordedDay: D(10),
  acceptance: { option: A, day: D(10) }, sessionDays: [D(20), D(22)], confounded: false, ...over,
});
const input = (days: readonly number[], values: readonly number[], executions: EpisodeExecution[], askDays = [D(9)]): EpisodeInput => ({
  target: { kind: 'energy', better: 'increase', chosenDay: D(9), askDays, trigger: null },
  readings: days.map((day, i) => ({ day: D(day), value: values[i] ?? 3, observers: null })),
  executions,
  splitSessions: [],
  allDisputedSessions: [],
});
const daysOf = (indexes: readonly number[], days: readonly number[]) => indexes.map((i) => days[i]);

describe('the phases', () => {
  it('before is the last five after rule 2, after is the first five after the LAST session', () => {
    const days = [...range(8, 19), 21, ...range(23, 30)];
    const [episode] = buildEpisodes(input(days, [], [work()]), STRICT).episodes;
    expect(daysOf(episode.before, days)).toEqual([15, 16, 17, 18, 19]);
    expect(daysOf(episode.after, days)).toEqual([23, 24, 25, 26, 27]);
    // Listed whatever rule 2 leaves out: here the same five.
    expect(daysOf(episode.lastFiveBeforeFirstSession, days)).toEqual([15, 16, 17, 18, 19]);
    expect([episode.spanStart, episode.spanEnd]).toEqual([D(15), D(27)]);
  });

  it('the change is average after less average before, turned round for a behaviour better when it shows less', () => {
    const days = [...range(11, 15), ...range(23, 27)];
    const values = [1, 2, 3, 4, 5, 5, 5, 5, 5, 5];
    const up = buildEpisodes(input(days, values, [work()]), STRICT).episodes[0];
    expect([up.startingLevel, up.change]).toEqual([3, 2]);
    const behaviour: EpisodeInput = {
      target: { kind: 'behaviour', better: 'decrease', chosenDay: D(9), askDays: [D(9)], trigger: null },
      readings: days.map((day, i) => ({ day: D(day), value: [0.5, 0.5, 0.5, 0.5, 0.5, 0.25, 0.25, 0.25, 0.25, 0.25][i], observers: ['c1'], times: ['17:30:00'] })),
      executions: [work()],
      splitSessions: [],
      allDisputedSessions: [],
    };
    const down = buildEpisodes(behaviour, STRICT).episodes[0];
    expect([down.startingLevel, down.change]).toEqual([0.5, 0.25]);
  });

  it('a later hand-picked option counts its last N from the day it was recorded, not from a later ask', () => {
    const days = [...range(11, 15), ...range(23, 27), ...range(34, 43), ...range(46, 50)];
    const second = work({ id: 'e2', option: B, recordedDay: D(40), acceptance: null, startDay: D(44), sessionDays: [D(44)] });
    const { episodes } = buildEpisodes(input(days, [], [work(), second], [D(9), D(41)]), { rule2: { version: 'lighter', lastN: 2 }, afterWithinDays: null });
    // Days 39 and 40 are left out; 41, before the ask that came after recording, counts.
    expect(daysOf(episodes[1].before, days)).toEqual([37, 38, 41, 42, 43]);
  });

  it('gives every field of an episode, worked by hand', () => {
    const days = [...range(11, 15), ...range(23, 27)];
    const result = buildEpisodes(input(days, [1, 2, 3, 2, 2, 4, 5, 4, 4, 3], [work(), work({ id: 'e2', acceptance: null, startDay: D(40), sessionDays: [D(40)] })]), STRICT);
    expect(result.better).toBe('increase');
    expect(result.episodes[0]).toEqual({
      executionId: 'e1', option: A, chosenThroughOptions: true, usable: true, reasons: [], sessions: 2,
      firstSessionDay: D(20), lastSessionDay: D(22), daysFirstToLast: 2,
      lastFiveBeforeFirstSession: [0, 1, 2, 3, 4], before: [0, 1, 2, 3, 4], after: [5, 6, 7, 8, 9],
      beforeValues: [1, 2, 3, 2, 2], afterValues: [4, 5, 4, 4, 3], spanStart: D(11), spanEnd: D(27), startingLevel: 2, change: 2,
    });
    expect([result.episodes[1].executionId, result.episodes[1].chosenThroughOptions]).toEqual(['e2', false]);
    const unreadable = buildEpisodes({ ...input(days, [], [work()]), target: { ...input(days, [], []).target, kind: 'speed' as 'energy' } }, STRICT);
    expect([unreadable.state, unreadable.better]).toEqual(['unreadable', null]);
  });

  it('an unusable episode carries no starting level and no change', () => {
    const days = [...range(11, 15), ...range(23, 27)];
    const [episode] = buildEpisodes(input(days, [], [work({ confounded: true })]), STRICT).episodes;
    expect([episode.usable, episode.startingLevel, episode.change]).toEqual([false, null, null]);
    expect(episode.beforeValues).toHaveLength(5);
  });
});

describe('the order executions come in changes nothing', () => {
  const days = [...range(11, 15), ...range(17, 22), ...range(24, 28)];
  const first = work({ sessionDays: [D(16)] });
  const second = work({ id: 'e2', option: B, recordedDay: D(17), acceptance: { option: B, day: D(17) }, startDay: D(23), sessionDays: [D(23)] });
  const other = work({ id: 'e3', option: null, acceptance: null, adherence: 'unknown', startDay: D(12), sessionDays: [] });
  const byId = (executions: EpisodeExecution[]) => Object.fromEntries(
    buildEpisodes(input(days, [], executions, [D(9), D(17)]), STRICT).episodes.map((e) => [e.executionId, e]),
  );

  it('for rule 3, whichever execution comes first', () => {
    const forwards = byId([first, second]);
    expect(forwards.e1.reasons).toEqual(['READING_SHARED']);
    expect(byId([second, first])).toEqual(forwards);
  });

  it('for rule 4, whichever execution comes first', () => {
    expect(byId([other, first, second])).toEqual(byId([second, other, first]));
    expect(byId([first, other]).e1.reasons).toEqual(['OTHER_WORK_IN_SPAN']);
  });
});

describe('the order of readings within one day', () => {
  const behaviour = (values: readonly number[], days: readonly number[]): EpisodeInput => ({
    target: { kind: 'behaviour', better: 'increase', chosenDay: D(9), askDays: [D(9)], trigger: null },
    readings: days.map((day, i) => ({ day: D(day), value: values[i], observers: ['c1'], times: ['17:30:00'] })),
    executions: [work()],
    splitSessions: [],
    allDisputedSessions: [],
  });
  const read = (built: ReturnType<typeof buildEpisodes>) => built.episodes.map((e) => [e.usable, e.reasons, e.change]);

  it('changes nothing when no phase edge falls inside a day', () => {
    const days = [11, 12, 12, 13, 14, ...range(23, 27)];
    const forwards = buildEpisodes(behaviour([0, 0, 1, 0, 0, 1, 1, 1, 1, 1], days), STRICT);
    const swapped = buildEpisodes(behaviour([0, 1, 0, 0, 0, 1, 1, 1, 1, 1], days), STRICT);
    expect(read(swapped)).toEqual(read(forwards));
    expect(forwards.episodes[0].change).toBeCloseTo(0.8, 12);
  });

  it('an edge inside a day is refused whichever reading comes first, so the order cannot decide the change', () => {
    const days = [11, 11, 12, 13, 14, 15, ...range(23, 27)];
    for (const values of [[0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1], [1, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1]]) {
      expect(read(buildEpisodes(behaviour(values, days), STRICT))).toEqual([[false, ['DAY_SPLIT'], null]]);
    }
  });

  it('nor its reasons: rule 5 is not read on a split day, so a second coach on one of its readings changes nothing', () => {
    const days = [11, 11, 12, 13, 14, 15, ...range(23, 27)];
    const withCoaches = (first: string[], second: string[]): EpisodeInput => {
      const built = behaviour(Array(11).fill(1), days);
      return { ...built, readings: built.readings.map((r, i) => (i === 0 ? { ...r, observers: first } : i === 1 ? { ...r, observers: second } : r)) };
    };
    expect(read(buildEpisodes(withCoaches(['c2'], ['c1']), STRICT))).toEqual([[false, ['DAY_SPLIT'], null]]);
    expect(read(buildEpisodes(withCoaches(['c1'], ['c2']), STRICT))).toEqual([[false, ['DAY_SPLIT'], null]]);
  });
});

describe('the number rule 4 removes', () => {
  it('counts episodes whose two phases were complete, where rule 4 was read, and not one too short to read', () => {
    const complete = work({ confounded: true });
    const tooShort = work({ id: 'e2', option: B, confounded: true, startDay: D(40), sessionDays: [D(40)] });
    const built = buildEpisodes(input([...range(11, 15), ...range(23, 27)], [], [complete, tooShort]), STRICT);
    expect(built.episodes.map((e) => e.reasons)).toEqual([['CONFOUNDED'], ['TOO_FEW_AFTER', 'CONFOUNDED']]);
    expect(built.removedByRule4).toBe(1);
  });
});

describe('inputs and rules', () => {
  it('delivered and undelivered together are every adherence state, so a new one must be placed', () => {
    expect([...DELIVERED_ADHERENCE, ...UNDELIVERED_ADHERENCE].sort()).toEqual([...ADHERENCE_STATES].sort());
  });

  it('a rule value outside its range throws, and a good one does not', () => {
    expect(() => assertEpisodeRules(STRICT)).not.toThrow();
    expect(() => assertEpisodeRules({ rule2: { version: 'lighter', lastN: 0 }, afterWithinDays: 1 })).not.toThrow();
    for (const bad of [
      { rule2: { version: 'lighter', lastN: -1 }, afterWithinDays: null },
      { rule2: { version: 'lighter' }, afterWithinDays: null },
      { rule2: { version: 'strict' }, afterWithinDays: 2.5 },
      { rule2: null, afterWithinDays: null },
    ]) {
      expect(() => assertEpisodeRules(bad as unknown as EpisodeRules)).toThrow(/^EPISODE_RULES_INVALID/);
    }
  });

  it('a list with a hole is unreadable, never a thrown error (App Overwatch 8245827750; JSON has no holes, so no golden case)', () => {
    /** The items, then one hole at the end. */
    const holed = <T,>(items: readonly T[]): T[] => Object.assign(new Array<T>(items.length + 1), items);
    const ok = input([...range(11, 15), ...range(23, 27)], [], [work()]);
    const session = { sessionId: 'd1', day: D(12), times: ['09:00:00'], observers: ['c1'] };
    for (const [bad, reason] of [
      [{ ...ok, splitSessions: new Array(1) }, 'UNREADABLE_SESSIONS'],
      [{ ...ok, allDisputedSessions: new Array(1) }, 'UNREADABLE_SESSIONS'],
      [{ ...ok, splitSessions: [{ sessionId: 's1', days: holed([D(12), D(13)]) }] }, 'UNREADABLE_SESSIONS'],
      [{ ...ok, allDisputedSessions: [{ ...session, times: holed(session.times) }] }, 'UNREADABLE_SESSIONS'],
      [{ ...ok, allDisputedSessions: [{ ...session, observers: holed(session.observers) }] }, 'UNREADABLE_SESSIONS'],
      [{ ...ok, readings: ok.readings.map((r, i) => (i === 0 ? { ...r, times: holed(['09:00:00']) } : r)) }, 'UNREADABLE_READING'],
    ] as const) {
      expect(buildEpisodes(bad as EpisodeInput, STRICT)).toMatchObject({ state: 'unreadable', reasons: [reason] });
    }
    expect(buildEpisodes(ok, STRICT)).toMatchObject({ state: 'read' });
  });
});

describe('a session on two days is never placed (8227183934 item 3; App Overwatch 8244387324)', () => {
  /** A small seeded generator, so a failure can be run again (as improvementComparison.test.ts). */
  function random(seed: number) {
    let state = seed >>> 0;
    return () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const OPTIONS: RecordedOption[] = [A, { ...A, lineage: 'drill-b' }, { ...A, lineage: 'drill-c' }];
  const pick = <T,>(next: () => number, list: readonly T[]): T => list[Math.floor(next() * list.length)];
  const whole = (next: () => number, below: number): number => Math.floor(next() * below);
  const coaches = (next: () => number): string[] => (next() < 0.9 ? ['c1'] : pick(next, [['c1', 'c2'], ['c2'], []]));
  const clocks = (next: () => number): string[] | null => (next() < 0.04 ? null
    : Array.from({ length: 1 + whole(next, 2) }, () => (next() < 0.85 ? '17:30:00' : pick(next, ['09:00:00', '11:50:00', '12:10:00', '18:00:00']))));

  /** Behaviour readings on most days, one to three pieces of work, and one or two sessions on two days. */
  function record(next: () => number): { input: EpisodeInput; rules: EpisodeRules } {
    const readings = range(1, 80).filter(() => next() < 0.85).flatMap((day) => (next() < 0.08 ? [day, day] : [day]))
      .map((day) => ({ day: D(day), value: whole(next, 5) / 4, observers: coaches(next), times: clocks(next) }));
    const executions = Array.from({ length: 1 + whole(next, 3) }, (_, w): EpisodeExecution => {
      const first = 14 + w * 22 + whole(next, 6);
      const sessionDays = Array.from({ length: 1 + whole(next, 3) }, (_, s) => D(first + s * (1 + whole(next, 2))));
      const accepted = first - 1 - whole(next, 10);
      const option = OPTIONS[w];
      return {
        id: `w${w}`, adherence: 'delivered_as_planned', startDay: next() < 0.5 ? D(first) : null, option, recordedDay: D(accepted),
        acceptance: next() < 0.8 ? { option, day: D(accepted - whole(next, 2)) } : null, sessionDays, confounded: next() < 0.03,
      };
    });
    const chosenDay = next() < 0.8 ? D(1 + whole(next, 6)) : null;
    const splitSessions = Array.from({ length: 1 + whole(next, 2) }, (_, k) => {
      const day = 1 + whole(next, 85);
      return { sessionId: `split-${k}`, days: [D(day), D(day + 1 + whole(next, 2))] };
    });
    const allDisputedSessions = Array.from({ length: whole(next, 3) }, (_, k) => (
      { sessionId: `disputed-${k}`, day: D(1 + whole(next, 85)), times: clocks(next), observers: coaches(next) }
    ));
    return {
      input: {
        target: {
          kind: 'behaviour', better: 'increase', chosenDay, askDays: chosenDay === null ? [] : [chosenDay],
          trigger: next() < 0.2 ? { evaluationDay: D(5 + whole(next, 60)), firingSideDays: 1 + whole(next, 4) } : null,
        },
        readings, executions, splitSessions, allDisputedSessions,
      },
      rules: {
        rule2: next() < 0.5 ? { version: 'strict' } : { version: 'lighter', lastN: whole(next, 6) },
        afterWithinDays: next() < 0.5 ? null : 4 + whole(next, 15),
      },
    };
  }

  /** Each episode as it stood before rule 3, which runs after, unchanged (8243843244, answer B). */
  const beforeRule3 = (input: EpisodeInput, rules: EpisodeRules) => buildEpisodes(input, rules).episodes.map((e) => {
    const shared = e.reasons.length === 1 && e.reasons[0] === 'READING_SHARED';
    return {
      usable: e.usable || shared, reasons: shared ? [] : e.reasons,
      beforeValues: e.beforeValues, afterValues: e.afterValues, spanStart: e.spanStart, spanEnd: e.spanEnd,
    };
  });

  it('an episode it does not refuse is the same wherever, and however, the session is placed on one of its days', () => {
    const next = random(2026);
    let placings = 0;
    let usableKept = 0;
    let withheld = 0;
    for (let n = 0; n < 1200; n += 1) {
      const { input, rules } = record(next);
      const listed = beforeRule3(input, rules);
      input.splitSessions.forEach((session, k) => {
        for (const day of session.days) {
          const rest = input.splitSessions.filter((_, j) => j !== k);
          // As a reading, anywhere among that day's readings, with any value, clocks and coaches; or with every report
          // disputed, as a session with only its clocks and coaches.
          const low = input.readings.filter((r) => r.day < day).length;
          const at = low + whole(next, input.readings.filter((r) => r.day === day).length + 1);
          const reading = { day, value: whole(next, 5) / 4, observers: coaches(next), times: clocks(next) };
          const placedAsReading = { ...input, splitSessions: rest, readings: [...input.readings.slice(0, at), reading, ...input.readings.slice(at)] };
          const placedAsDisputed = {
            ...input, splitSessions: rest, allDisputedSessions: [...input.allDisputedSessions, { sessionId: session.sessionId, day, times: clocks(next), observers: coaches(next) }],
          };
          for (const placed of [placedAsReading, placedAsDisputed]) {
            const got = beforeRule3(placed, rules);
            listed.forEach((episode, i) => {
              if (episode.reasons.includes('SESSION_ON_TWO_DAYS')) {
                if (got[i].usable) withheld += 1;
                return;
              }
              placings += 1;
              if (episode.usable) usableKept += 1;
              expect([n, day, got[i]]).toEqual([n, day, episode]);
            });
          }
        }
      });
    }
    // The check is not empty: usable episodes were placed against, and some refused ones would have been usable.
    expect(placings).toBeGreaterThan(6000);
    expect(usableKept).toBeGreaterThan(300);
    expect(withheld).toBeGreaterThan(0);
  });
});

describe('only its named readers import it', () => {
  const APP = path.resolve(__dirname, '../../..');
  // The comparison (slice 2b) is the one module that reads episodes, and it is not wired either.
  const ALLOWED = new Set([
    'improvementEpisodes.test.ts', 'improvementEpisodesGolden.test.ts',
    'improvementComparison.ts', 'improvementComparison.test.ts', 'improvementComparisonGolden.test.ts',
    // A test, not a caller: it reads The Work's own saved requests as episodes (slice 10 PR 1, GO 8248499934).
    'interventionExecutionOptionSessions.pg.test.ts',
    // Slice 8: the readings around each piece of work run it once for each piece (8281330162, 8281437526).
    'improvementWorkReadings.ts',
    // Slice 8's card takes only the reason type, to word every reason; its test reads the reason list (8281330162).
    'GapWorkReadings.tsx', 'GapWorkReadings.test.tsx',
  ]);

  function sources(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      if (entry.name === 'node_modules' || entry.name === '.next' || entry.name.startsWith('.')) return [];
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) return sources(full);
      return /\.(tsx?|mjs|cjs|js)$/.test(entry.name) ? [full] : [];
    });
  }

  it('no file under apps/web imports improvementEpisodes but its own tests and its named readers', () => {
    const importers = sources(APP)
      .filter((file) => !file.endsWith(`${path.sep}improvementEpisodes.ts`))
      .filter((file) => /improvementEpisodes['"]/.test(fs.readFileSync(file, 'utf8')))
      .map((file) => path.basename(file));
    expect(importers.filter((name) => !ALLOWED.has(name))).toEqual([]);
    // The search itself finds the importers it should.
    expect(importers.sort()).toEqual([...ALLOWED].sort());
  });
});
