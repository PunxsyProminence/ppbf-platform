/**
 * The pure parts of improvementDrafts.ts (slice 12, PR b): the algorithm version's pin, the list as stored, and the
 * limit rows. The writer and the read against PostgreSQL are in improvementDrafts.pg.test.ts.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import type { GatherResult } from './improvementGather';
import {
  IMPROVEMENT_DRAFT_ALGORITHM_VERSION, IMPROVEMENT_DRAFT_ENGINE, IMPROVEMENT_DRAFT_FINGERPRINTS, limitRowsOf, storedList,
} from './improvementDrafts';
import type { ImprovementLimitsReading } from './improvementLimitsLoader';

type Listed = Extract<GatherResult, { kind: 'listed' }>;
const WEB = path.resolve(__dirname, '../../..');
const GOLDEN = path.resolve(WEB, '../../research/sim/golden/improvement_gather.json');
// The table's keys and white space (the migration's no-words check, Unicode White_Space).
const WORDS_KEYS = ['name', 'words', 'freeText', 'condition_text', 'stopRules', 'universalStopRules', 'coachSet', 'limitId', 'limit_id', 'cap_id'];
const WHITE_SPACE = /[\t-\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/;

/** The files the pin hashes, in this order. */
const HASHED = ['src/lib/drillCueRule.ts', 'src/server/pilot/improvementGather.ts', 'src/server/pilot/improvementGatherLoader.ts',
  'src/server/pilot/improvementLimits.ts', 'src/server/pilot/improvementLimitsLoader.ts'];

function fingerprint(read: (file: string) => string = (file) => fs.readFileSync(path.join(WEB, file), 'utf8')): string {
  const hash = createHash('sha256');
  for (const file of HASHED) hash.update(`${file}\0${read(file).replace(/\r\n/g, '\n')}\0`);
  return hash.digest('hex');
}

/** Every key at any depth, and every string. */
function walk(value: unknown, keys: string[] = [], strings: string[] = []): { keys: string[]; strings: string[] } {
  if (typeof value === 'string') strings.push(value);
  else if (Array.isArray(value)) for (const item of value) walk(item, keys, strings);
  else if (value !== null && typeof value === 'object') {
    for (const [key, inner] of Object.entries(value)) { keys.push(key); walk(inner, keys, strings); }
  }
  return { keys, strings };
}

const golden = (JSON.parse(fs.readFileSync(GOLDEN, 'utf8')) as { cases: Array<{ id: string; expected: { kind?: string } }> }).cases
  .filter((c) => c.expected.kind === 'listed') as unknown as Array<{ id: string; expected: Listed }>;

describe('the algorithm version', () => {
  test('the pin hashes these files, and every value import between them is one of them', () => {
    expect(HASHED).toEqual([...HASHED].sort());
    for (const file of HASHED) {
      const text = fs.readFileSync(path.join(WEB, file), 'utf8');
      for (const [, spec] of text.matchAll(/^import\s+(?!type\b)[^;]*?\bfrom '(\.[^']*)';/gm)) {
        const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), `${spec}.ts`));
        // Imports of other modules' helpers are not hashed (the constant's comment says so); improvement modules are.
        if (/improvement|drillCueRule/.test(target)) expect({ file, target, hashed: HASHED.includes(target) }).toEqual({ file, target, hashed: true });
      }
    }
  });

  test('the current version names the current fingerprint, and the saved version carries it', () => {
    expect({ version: IMPROVEMENT_DRAFT_ENGINE, fingerprint: fingerprint() })
      .toEqual({ version: 'improve@2', fingerprint: IMPROVEMENT_DRAFT_FINGERPRINTS[IMPROVEMENT_DRAFT_ENGINE] });
    expect(IMPROVEMENT_DRAFT_ALGORITHM_VERSION).toBe(`improve@2+${fingerprint().slice(0, 12)}`);
    expect(IMPROVEMENT_DRAFT_ALGORITHM_VERSION).toMatch(/^[^\s]{1,64}$/);
  });

  test('negative control: a changed hashed file changes the fingerprint', () => {
    const changed = fingerprint((file) => fs.readFileSync(path.join(WEB, file), 'utf8') + (file.endsWith('improvementLimits.ts') ? '\n' : ''));
    expect(changed).not.toBe(IMPROVEMENT_DRAFT_FINGERPRINTS[IMPROVEMENT_DRAFT_ENGINE]);
  });
});

describe('the list as stored', () => {
  test('every listed golden case is stored with none of the words keys and no white space, and keeps its options in order', () => {
    expect(golden.length).toBeGreaterThan(30);
    for (const { id, expected } of golden) {
      const stored = storedList(expected);
      const { keys, strings } = walk(stored);
      expect([id, keys.filter((key) => WORDS_KEYS.includes(key)), strings.filter((text) => WHITE_SPACE.test(text))]).toEqual([id, [], []]);
      for (const heading of ['options', 'pastALimit'] as const) {
        expect([id, (stored[heading] as Array<{ key: string }>).map((o) => o.key)]).toEqual([id, expected[heading].map((o) => o.key)]);
      }
    }
  });

  test('what is kept: identity, reasons, earlier work, the limits check without row ids, facts, steps and notes', () => {
    const usual = golden.find((c) => c.id === 'usual-list')?.expected as Listed;
    const stored = storedList(usual) as { options: Array<Record<string, any>> }; // eslint-disable-line @typescript-eslint/no-explicit-any
    const workout = stored.options.find((o) => o.identity.kind === 'workout' && o.workout.steps.some((s: { typed: boolean }) => s.typed));
    expect(workout?.workout.steps.find((s: { typed: boolean }) => s.typed)).toEqual({ ordinal: expect.any(Number), drill: null, typed: true });
    const drill = stored.options.find((o) => o.identity.kind === 'drill') as Record<string, unknown>;
    const source = usual.options.find((o) => o.key === drill.key) as Listed['options'][number];
    expect(drill).toEqual({
      key: source.key, identity: source.identity, currentVersion: source.currentVersion, otherVersionsListed: source.otherVersionsListed,
      reasons: source.reasons, earlier: source.earlier, limits: { ...source.limits, toConfirm: source.limits.toConfirm.map(({ limit }) => ({ limit })) },
      drill: source.drill && (({ stopRules: _s, universalStopRules: _u, ...facts }) => facts)(source.drill), // eslint-disable-line @typescript-eslint/no-unused-vars
      workout: source.workout,
    });
    expect(Object.keys(storedList(usual)).sort()).toEqual(['askFor', 'athleteIsMinor', 'notes', 'options', 'pastALimit']);
  });

  test('a step with no library drill is marked typed in an option past a limit too', () => {
    // No golden case has one, so the usual list's workout is put past a limit.
    const usual = golden.find((c) => c.id === 'usual-list')?.expected as Listed;
    const workout = usual.options.find((o) => o.workout?.steps.some((s) => s.drill === null)) as Listed['options'][number];
    const typed = (workout.workout?.steps ?? []).filter((s) => s.drill === null).map((s) => ({ ordinal: s.ordinal, drill: null, typed: true }));
    expect(typed.length).toBeGreaterThan(0);
    const stored = storedList({ ...usual, options: [], pastALimit: [workout] }) as { pastALimit: Array<Record<string, any>> }; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(stored.pastALimit[0].workout.steps.filter((s: { typed: boolean }) => s.typed)).toEqual(typed);
  });

  test('a limit past is named by its name and keeps its own value; its row id is left out', () => {
    const past = golden.flatMap((c) => c.expected.pastALimit.map((o) => ({ id: c.id, o })))
      .find(({ o }) => o.limits.pastLimits.some((p) => p.limit === 'highest_allowed_stage'));
    expect(past).toBeDefined();
    const stored = (storedList(golden.find((c) => c.id === past?.id)?.expected as Listed).pastALimit as Array<Record<string, any>>) // eslint-disable-line @typescript-eslint/no-explicit-any
      .find((o) => o.key === past?.o.key);
    const shown = past?.o.limits.pastLimits.find((p) => p.limit === 'highest_allowed_stage') as { highestAllowedStage: string; optionLevel: string };
    expect(stored?.limits.pastLimits).toContainEqual({ limit: 'highest_allowed_stage', highestAllowedStage: shown.highestAllowedStage, optionLevel: shown.optionLevel });
  });

  test('a key the gather adds later is dropped at any depth, and a shape it does not know is refused', () => {
    const usual = golden.find((c) => c.id === 'usual-list')?.expected as Listed;
    const option = usual.options[0];
    const grown = {
      ...usual, coachNote: 'A sentence a coach typed', options: [{ ...option, title: 'Typed title', identity: { ...option.identity, label: 'x' },
        earlier: { ...option.earlier, said: 'words' } }, ...usual.options.slice(1)],
    } as unknown as Listed;
    const { keys } = walk(storedList(grown));
    expect(keys.filter((key) => ['coachNote', 'title', 'label', 'said'].includes(key))).toEqual([]);
    const odd = { ...usual, askFor: [{ limit: 'supervision' }] } as unknown as Listed;
    expect(() => storedList(odd)).toThrow('improvement_draft_unknown_shape');
    const flat = { ...usual, options: [{ ...option, identity: 'drill' }] } as unknown as Listed;
    expect(() => storedList(flat)).toThrow('improvement_draft_unknown_shape');
  });
});

describe('the limit rows', () => {
  const at = '2026-12-01T15:00:00.000Z';
  const limit = (id: string) => ({ limit_id: id, value_number: 1, value_text: null, set_at: at, set_by_role: 'coach' as const });
  const read = (reading: ImprovementLimitsReading['reading']): ImprovementLimitsReading => ({ reading, hardOpenDaysIn7: null, throughDay: '2026-12-01' });

  test('each limit maps to its row in force, not_set or not_read, from the reading', () => {
    expect(limitRowsOf(read({
      athleteId: 'a', contactCap: { cap_id: 'cap-1', highest_allowed_stage: 'none', max_hard_open_sessions_per_7_days: null, set_at: at, set_by_role: 'coach' },
      minorLimits: { athleteIsMinor: true, limits: { heat_exposure_minutes_per_session: limit('heat-1'), weight_cut_max_percent_body_weight: null, supervision: limit('sup-1') } },
    }))).toEqual({
      heat_exposure_minutes_per_session: 'heat-1', weight_cut_max_percent_body_weight: 'not_set', supervision: 'sup-1',
      highest_allowed_stage: 'cap-1', max_hard_open_sessions_per_7_days: 'not_set',
    });
    expect(limitRowsOf(read({ athleteId: 'a', contactCap: null, minorLimits: 'unavailable' }))).toEqual({
      heat_exposure_minutes_per_session: 'not_read', weight_cut_max_percent_body_weight: 'not_read', supervision: 'not_read',
      highest_allowed_stage: 'not_set', max_hard_open_sessions_per_7_days: 'not_set',
    });
    const none = limitRowsOf(read(null));
    expect(Object.values(none)).toEqual(['not_read', 'not_read', 'not_read', 'not_read', 'not_read']);
    expect(limitRowsOf(read({ athleteId: 'a', contactCap: 'unavailable', minorLimits: { athleteIsMinor: false, limits: {
      heat_exposure_minutes_per_session: null, weight_cut_max_percent_body_weight: null, supervision: null } } })).highest_allowed_stage).toBe('not_read');
  });
});
