import fs from 'node:fs';
import path from 'node:path';

import { type StoredHeight, type StoredTestResult, testDayChanges } from './improvementTestDayAndLoad';
import type { RetestInput } from './retestTraining';

const ORG = 'org-1';
const ATHLETE = 'athlete-1';
/** Sessions on 2026-05-04, 05-08 and 05-15: before is up to 05-03, after from 05-16. */
const WORK = { organizationId: ORG, athleteId: ATHLETE, sessionDays: ['2026-05-08', '2026-05-04', '2026-05-15'] };
const AS_OF = '2026-06-30T16:00:00Z';

/** A jump result on `day`, recorded at 16:00 that day (EDT), version 1. */
function result(n: number, day: string, value: number, extra: Partial<RetestInput> = {}, row: Partial<StoredTestResult> = {}): StoredTestResult {
  return {
    organizationId: ORG, athleteId: ATHLETE, protocolVersion: 1, ...row,
    result: {
      protocol_id: 'ppbf-jump-cmj-height', test_name: 'Countermovement jump', kind: 'jump', side: 'none', unit: 'cm',
      administered_on: day, value, shuttle: null, method: null, recorded_at: `${day}T20:00:00Z`, order_id: `a-${n}`, ...extra,
    },
  };
}
const cod = (n: number, day: string, value: number, side: 'left' | 'right', extra: Partial<RetestInput> = {}) => result(n, day, value, {
  protocol_id: 'ppbf-cod-505-5m', test_name: '505', kind: 'timed', unit: 's', side, method: 'timing_gates', ...extra,
});
function height(id: string, measuredOn: string, cm: number, extra: Partial<StoredHeight> = {}): StoredHeight {
  return { organizationId: ORG, athleteId: ATHLETE, heightId: id, measuredOn, heightCm: cm, recordedAt: `${measuredOn}T21:00:00Z`, supersedesHeightId: null, ...extra };
}
const changes = (results: StoredTestResult[], heights: StoredHeight[] = [], extra: Partial<Parameters<typeof testDayChanges>[0]> = {}) => (
  testDayChanges({ organizationId: ORG, athleteId: ATHLETE, work: WORK, results, heights, asOf: AS_OF, ...extra }));
function groups(results: StoredTestResult[], heights: StoredHeight[] = [], extra: Partial<Parameters<typeof testDayChanges>[0]> = {}) {
  const answer = changes(results, heights, extra);
  if (answer.state !== 'read') throw new Error(`expected a read, got ${JSON.stringify(answer)}`);
  return answer.groups;
}
const refusalsOf = (answer: { state: string; refusals?: readonly { reason: string }[] }) => (
  answer.state === 'refused' ? answer.refusals?.map((r) => r.reason) : answer.state);

describe('test-day change', () => {
  test('the latest day before the first session and the first day after the last, with buildRetestPairs\' difference', () => {
    const answer = changes([result(1, '2026-04-10', 29), result(2, '2026-04-20', 30.5), result(3, '2026-05-20', 32)]);
    expect(answer).toEqual({
      state: 'read', firstSessionDay: '2026-05-04', lastSessionDay: '2026-05-15',
      groups: [{
        protocolId: 'ppbf-jump-cmj-height', side: 'none', kind: 'jump', laterDays: [], reasons: [],
        before: [{ assessmentId: 'a-2', day: '2026-04-20', value: 30.5, shuttle: null, unit: 'cm', method: null, protocolVersion: 1, height: null }],
        after: [{ assessmentId: 'a-3', day: '2026-05-20', value: 32, shuttle: null, unit: 'cm', method: null, protocolVersion: 1, height: null }],
        difference: { kind: 'more', amount: 1.5 },
      }],
    });
    expect(Object.isFrozen(answer)).toBe(true);
    expect(groups([result(1, '2026-04-20', 32), result(2, '2026-05-20', 31.25)])[0].difference).toEqual({ kind: 'less', amount: 0.75 });
    expect(groups([result(1, '2026-04-20', 32), result(2, '2026-05-20', 32)])[0].difference).toEqual({ kind: 'same' });
  });

  test('"after" is the first test day after the work; a later result changes nothing but the list of later days (8252343788)', () => {
    const two = groups([result(1, '2026-04-20', 30), result(2, '2026-05-20', 31)]);
    const three = groups([result(1, '2026-04-20', 30), result(2, '2026-05-20', 31), result(3, '2026-06-20', 35), result(4, '2026-06-25', 36)]);
    expect(three).toEqual([{ ...two[0], laterDays: ['2026-06-20', '2026-06-25'] }]);
  });

  test('a first day after that cannot be compared is named, and a later day is not searched for a better one', () => {
    const [group] = groups([result(1, '2026-04-20', 30), result(2, '2026-05-20', 31), result(3, '2026-05-20', 32), result(4, '2026-06-20', 33)]);
    expect(group).toMatchObject({ reasons: ['TWO_ON_ONE_DAY'], difference: null, laterDays: ['2026-06-20'] });
    expect(group.after.map((r) => r.assessmentId)).toEqual(['a-2', 'a-3']);
  });

  test('a session day is on neither side, and a result recorded after asOf is not seen', () => {
    expect(groups([result(1, '2026-05-04', 30), result(2, '2026-05-10', 31), result(3, '2026-05-15', 32)])).toEqual([]);
    const late = result(2, '2026-05-20', 31, { recorded_at: '2026-07-01T12:00:00Z' });
    expect(groups([result(1, '2026-04-20', 30), late])[0].reasons).toEqual(['NO_RESULT_AFTER']);
    expect(groups([result(1, '2026-05-20', 30)])[0].reasons).toEqual(['NO_RESULT_BEFORE']);
  });

  test('the 505 is read by side: two results on one day are named only for the same side (8227183934 item 7)', () => {
    const read = groups([cod(1, '2026-04-20', 2.61, 'left'), cod(2, '2026-04-20', 2.58, 'right'), cod(3, '2026-05-20', 2.55, 'left'),
      cod(4, '2026-05-20', 2.6, 'right'), cod(5, '2026-05-20', 2.57, 'right')]);
    expect(read.map((g) => [g.side, g.reasons, g.difference])).toEqual([
      ['left', [], { kind: 'less', amount: 0.06 }],
      ['right', ['TWO_ON_ONE_DAY'], null],
    ]);
  });

  test('the shuttle and a change of method keep their dated results, with no amount', () => {
    const shuttle = (n: number, day: string, level: number, at: number) => result(n, day, level, {
      protocol_id: 'ppbf-shuttle-20m', test_name: '20-m shuttle run', kind: 'shuttle', unit: 'level', shuttle: at });
    const [run] = groups([shuttle(1, '2026-04-20', 6, 3), shuttle(2, '2026-05-20', 7, 1)]);
    expect(run).toMatchObject({ difference: { kind: 'not_computed' }, reasons: [] });
    expect(run.before[0]).toMatchObject({ value: 6, shuttle: 3, unit: 'level' });
    const [timed] = groups([cod(1, '2026-04-20', 2.6, 'left'), cod(2, '2026-05-20', 2.5, 'left', { method: 'stopwatch' })]);
    expect(timed).toMatchObject({ difference: { kind: 'not_compared' }, reasons: [] });
    expect(groups([cod(1, '2026-04-20', 2.6, 'left', { method: null }), cod(2, '2026-05-20', 2.5, 'left', { method: null })])[0].difference)
      .toEqual({ kind: 'not_compared' });
  });

  test.each([
    ['a version not stored', { protocolVersion: null }, {}, ['VERSION_NOT_KNOWN']],
    ['another version', { protocolVersion: 2 }, {}, ['VERSIONS_DIFFER']],
    ['another unit', {}, { unit: 'in' }, ['UNITS_DIFFER']],
    ['no version and another unit', { protocolVersion: null }, { unit: 'in' }, ['VERSION_NOT_KNOWN', 'UNITS_DIFFER']],
  ])('%s is named, never compared', (_label, row, extra, reasons) => {
    const [group] = groups([result(1, '2026-04-20', 30), result(2, '2026-05-20', 31, extra, row)]);
    expect(group).toMatchObject({ reasons, difference: null });
    expect(group.after).toHaveLength(1);
  });

  describe('height beside each result', () => {
    const at = (heights: StoredHeight[], extra = {}) => {
      const [group] = groups([result(1, '2026-04-20', 30), result(2, '2026-05-20', 31)], heights, extra);
      return [group.before[0].height, group.after[0].height];
    };

    test('the latest measured on or before the day, with its own date; none before the first', () => {
      expect(at([height('h1', '2026-04-25', 150.5), height('h2', '2026-05-20', 151), height('h3', '2026-06-01', 152)]))
        .toEqual([null, { heightCm: 151, measuredOn: '2026-05-20' }]);
      expect(at([height('h1', '2026-03-01', 149), height('h2', '2026-04-25', 150.5)]))
        .toEqual([{ heightCm: 149, measuredOn: '2026-03-01' }, { heightCm: 150.5, measuredOn: '2026-04-25' }]);
    });

    test('a reading replaced by a correction recorded by asOf is not used; one corrected after asOf still is', () => {
      const wrong = height('h1', '2026-04-01', 160);
      const fixed = height('h2', '2026-04-01', 150, { supersedesHeightId: 'h1', recordedAt: '2026-04-02T12:00:00Z' });
      expect(at([wrong, fixed])).toEqual([{ heightCm: 150, measuredOn: '2026-04-01' }, { heightCm: 150, measuredOn: '2026-04-01' }]);
      expect(at([wrong, { ...fixed, recordedAt: '2026-07-01T12:00:00Z' }])[0]).toEqual({ heightCm: 160, measuredOn: '2026-04-01' });
      // A correction carries its own measured day (athleteHeights.ts), so it can move a reading earlier: the one replaced is still not used.
      expect(at([{ ...wrong, measuredOn: '2026-04-10' }, fixed])[0]).toEqual({ heightCm: 150, measuredOn: '2026-04-01' });
    });

    test('two readings on one day: the one recorded last; a reading recorded after asOf is not known', () => {
      expect(at([height('h1', '2026-04-01', 150), height('h2', '2026-04-01', 151, { recordedAt: '2026-04-01T22:00:00Z' })])[0])
        .toEqual({ heightCm: 151, measuredOn: '2026-04-01' });
      expect(at([height('h1', '2026-04-01', 150, { recordedAt: '2026-07-01T00:00:00Z' })])).toEqual([null, null]);
    });
  });

  test('a work with no session day says nothing', () => {
    expect(changes([result(1, '2026-04-20', 30)], [], { work: { ...WORK, sessionDays: [] } }))
      .toEqual({ state: 'not_stated', reasons: ['NO_SESSION_DAYS'] });
  });

  describe('refused by name, the whole answer', () => {
    test('rows of another gym or athlete, and a work of another', () => {
      const answer = changes([result(1, '2026-04-20', 30, {}, { organizationId: 'org-2' }), result(2, '2026-05-20', 31, {}, { athleteId: 'athlete-2' })],
        [height('h1', '2026-04-01', 150, { athleteId: 'athlete-2' })], { work: { ...WORK, organizationId: 'org-2' } });
      expect(answer).toEqual({
        state: 'refused',
        refusals: [
          { input: 'height', id: 'h1', reason: 'OTHER_ATHLETE' },
          { input: 'result', id: 'a-1', reason: 'OTHER_GYM' },
          { input: 'result', id: 'a-2', reason: 'OTHER_ATHLETE' },
          { input: 'work', id: null, reason: 'OTHER_GYM' },
        ],
      });
    });

    test.each([
      ['a day that is not a calendar day', { administered_on: '2026-02-30' }],
      ['a value that is not a number', { value: '31' as unknown as number }],
      ['a value that is not finite', { value: Number.NaN }],
      ['a shuttle with no shuttle number', { kind: 'shuttle' as const, shuttle: null }],
      ['a jump with a shuttle number', { shuttle: 3 }],
      ['a skill rating, which the loader leaves out', { kind: 'skill_rating' as unknown as 'jump', protocol_id: 'ppbf-skill-rubric-jab' }],
      ['an unknown side', { side: 'both' as unknown as 'none' }],
      ['no unit', { unit: ' ' }],
      ['a method that is not text', { method: 7 as unknown as string }],
      ['a recorded time with no zone', { recorded_at: '2026-05-20T20:00:00' }],
      ['no assessment id', { order_id: '' }],
      ['no protocol', { protocol_id: '' }],
    ])('%s', (_label, extra) => {
      expect(refusalsOf(changes([result(1, '2026-04-20', 30), result(2, '2026-05-20', 31, extra)]))).toEqual(['UNREADABLE_RESULT']);
    });

    test('a version that is not a whole number above zero, a kind other than its protocol\'s, a day after asOf\'s', () => {
      expect(refusalsOf(changes([result(1, '2026-04-20', 30, {}, { protocolVersion: 0 })]))).toEqual(['UNREADABLE_RESULT']);
      expect(refusalsOf(changes([result(1, '2026-04-20', 30), result(2, '2026-05-20', 31, { kind: 'mobility' })]))).toEqual(['UNREADABLE_RESULT']);
      expect(refusalsOf(changes([result(1, '2026-07-02', 30, { recorded_at: '2026-06-30T12:00:00Z' })]))).toEqual(['UNREADABLE_RESULT']);
      // Recorded after asOf, the same row is only not yet seen.
      expect(changes([result(1, '2026-07-02', 30)]).state).toBe('read');
    });

    test('two rows with one id, a height that cannot be read, a session day that cannot be read', () => {
      expect(refusalsOf(changes([result(1, '2026-04-20', 30), result(1, '2026-05-20', 31)]))).toEqual(['DUPLICATE_RESULT']);
      expect(refusalsOf(changes([], [height('h1', '2026-04-01', 150), height('h1', '2026-04-02', 151)]))).toEqual(['DUPLICATE_HEIGHT']);
      for (const bad of [{ heightCm: 0 }, { heightCm: '150.5' as unknown as number }, { measuredOn: '2026-13-01' }, { recordedAt: '2026-04-01' },
        { supersedesHeightId: '' }, { heightId: '' }]) {
        expect(refusalsOf(changes([], [height('h1', '2026-04-01', 150, bad)]))).toEqual(['UNREADABLE_HEIGHT']);
      }
      expect(refusalsOf(changes([], [], { work: { ...WORK, sessionDays: ['2026-05-04', '05/08/2026'] } }))).toEqual(['UNREADABLE_SESSION_DAY']);
      expect(refusalsOf(changes([], [], { work: { ...WORK, sessionDays: ['2026-05-04', , '2026-05-15'] as string[] } }))).toEqual(['UNREADABLE_SESSION_DAY']);
    });

    test('a subject or asOf that cannot be read throws', () => {
      expect(() => changes([], [], { organizationId: '' })).toThrow(TypeError);
      expect(() => changes([], [], { asOf: '2026-06-30' })).toThrow(TypeError);
    });
  });
});

describe('nothing in the app calls it yet', () => {
  test('no file under apps/web but its two tests imports the module', () => {
    const webRoot = path.resolve(__dirname, '../../..');
    const found: string[] = [];
    const walk = (folder: string) => {
      for (const entry of fs.readdirSync(path.join(webRoot, folder), { withFileTypes: true })) {
        const relative = folder ? `${folder}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          if (!['node_modules', '.next', 'coverage'].includes(entry.name)) walk(relative);
        } else if (/\.(ts|tsx|mjs|js)$/.test(entry.name) && /improvementTestDayAndLoad['"`]/.test(fs.readFileSync(path.join(webRoot, relative), 'utf8'))) {
          found.push(relative);
        }
      }
    };
    walk('');
    expect(found.sort()).toEqual(['src/server/pilot/improvementTestDayAndLoad.test.ts', 'src/server/pilot/improvementTestDayAndLoadGolden.test.ts']);
  });
});
