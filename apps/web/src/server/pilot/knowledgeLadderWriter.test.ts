// SHADOW build item 14, without a database: the payload restriction on `evaluation` (#2967 release gate 1), the lesson hold in
// the writer (D2, D5), the switch, and the review point. The database half is knowledgeLadderWriter.pg.test.ts.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { LESSON_LABELS } from './learningPolicies';
import {
  assertLadderEvaluation,
  assertLessonEvaluation,
  insertLadderSnapshot,
  isKnowledgeLadderWriterEnabled,
  KNOWLEDGE_LADDER_WRITER_ENV,
  ladderEvaluation,
  lastClosedReviewPoint,
  LESSON_ALGORITHM_VERSION,
  LESSON_ENGINE_FINGERPRINTS,
  LESSON_ENGINE_VERSION,
  PATTERN_ALGORITHM_VERSION,
  PATTERN_ENGINE_FINGERPRINTS,
  PATTERN_ENGINE_VERSION,
  writePatternSnapshots,
  type LadderSnapshotRow,
} from './knowledgeLadderWriter';
import type { LessonRowEvaluation } from './lessonRow';
import type { PatternTierEvaluation } from './patterns/tiers';

jest.mock('./db', () => ({
  withPoolClient: jest.fn(() => { throw new Error('no connection may be taken'); }),
  query: jest.fn(() => { throw new Error('nothing may be read'); }),
}));

const ID = '0b5d1c8e-7a7e-4f53-9d0e-2f6a4c1b9e01';
const OTHER_ID = '6f1c2b3a-4d5e-4f60-8a1b-2c3d4e5f6a7b';

/** An engine answer carrying everything the snapshot must NOT keep: counts, coach pairs, account ids. */
const engine = {
  organizationId: 'org-1', athleteId: 'ath-1', behaviourKey: 'bk_a', tier: 'emerging',
  standings: {
    emerging: { met: true, shortfalls: [] },
    pattern: { met: false, shortfalls: ['sessions', 'observers'] },
    established: { met: false, shortfalls: ['sessions', 'span', 'lapsed'] },
  },
  counts: { sessions: 3, codedChances: 5, occurrences: 4, share: 0.8, contexts: 1, spanDays: 9, coaches: 1, doubleCodedShare: 0, trailingMisses: 0 },
  withheld: ['VIDEO_CONTRADICTS_OBSERVER'],
  disputed: { attempts: 1, observationIds: [ID] },
  uncountedDissent: { attempts: 0, observationIds: [] },
  heldForRulingConflict: { attempts: 0, observationIds: [] },
  singleObserver: true,
  calibrationBarInForce: true,
  unverifiedObservationIds: [OTHER_ID],
  unverifiedCounts: { codedChances: 1, occurrences: 1 },
  pairCalibrations: [{ observers: ['Coach.Name@example.org', 'acct-b'], calibrated: true }],
  attribution: { athlete: 3 },
  asOf: '2026-07-01T00:00:00.000Z',
  humanReviewRequired: true,
} as unknown as PatternTierEvaluation;

// The snapshot's admitted reports: every listed id must be one of them.
const ADMITTED = [ID, OTHER_ID];
const good = () => JSON.parse(JSON.stringify(ladderEvaluation(engine))) as Record<string, unknown>;
const refused = (value: unknown) => expect(() => assertLadderEvaluation(value, ADMITTED)).toThrow('KNOWLEDGE_LADDER_EVALUATION_NOT_IDS_AND_CODES');

describe('evaluation holds ids, reason codes and yes/no flags only', () => {
  test('the snapshot keeps the codes, flags and listed ids, and nothing else of the engine\'s answer', () => {
    const payload = good();
    expect(payload).toEqual({
      standings: engine.standings,
      withheld: ['VIDEO_CONTRADICTS_OBSERVER'],
      singleObserver: true,
      disputedObservationIds: [ID],
      uncountedDissentObservationIds: [],
      heldForRulingConflictObservationIds: [],
      unverifiedObservationIds: [OTHER_ID],
    });
    expect(() => assertLadderEvaluation(payload, ADMITTED)).not.toThrow();
    const text = JSON.stringify(payload);
    for (const absent of ['Coach.Name@example.org', 'acct-b', 'counts', 'share', 'pairCalibrations', 'attribution', 'org-1', 'ath-1', 'bk_a']) {
      expect(text).not.toContain(absent);
    }
  });

  test.each([...LESSON_LABELS, 'effect', 'effect_supported', 'no_effect', 'no_effect_detected'])(
    'the word %s can be stored nowhere: not as a code, an id, a flag, a key or a nested key',
    (word) => {
      const asShortfall = good();
      (asShortfall.standings as Record<string, { shortfalls: string[] }>).pattern.shortfalls.push(word);
      refused(asShortfall);
      refused({ ...good(), withheld: [word] });
      refused({ ...good(), unverifiedObservationIds: [word] });
      refused({ ...good(), singleObserver: word });
      refused({ ...good(), [word]: true });
      refused({ ...good(), standings: { ...(good().standings as object), [word]: { met: true, shortfalls: [] } } });
      const nested = good();
      (nested.standings as Record<string, Record<string, unknown>>).emerging[word] = 'effect';
      refused(nested);
    },
  );

  test('free text, names, account ids, numbers, missing or extra keys and non-objects are refused', () => {
    refused({ ...good(), withheld: ['Coach saw it twice'] });
    refused({ ...good(), disputedObservationIds: ['Coach.Name@example.org'] });
    refused({ ...good(), disputedObservationIds: [ID.toUpperCase()] });
    refused({ ...good(), singleObserver: 1 });
    refused({ ...good(), note: 'x' });
    const missing = good();
    delete missing.withheld;
    refused(missing);
    const shortStanding = good();
    delete (shortStanding.standings as Record<string, unknown>).established;
    refused(shortStanding);
    const counted = good();
    (counted.standings as Record<string, Record<string, unknown>>).emerging.met = 0.8;
    refused(counted);
    refused([good()]);
    refused(null);
    refused(JSON.stringify(good()));
    refused(Object.assign(Object.create({ inherited: true }), good()));
  });

  test('every listed id is one of the snapshot\'s admitted reports, in a dense list', () => {
    // Another report, another gym's or athlete's, or a UUID-shaped account id: well formed, not admitted.
    refused({ ...good(), disputedObservationIds: ['11111111-2222-4333-8444-555555555555'] });
    refused({ ...good(), unverifiedObservationIds: ['c0ffee00-0000-4000-8000-000000000001'] });
    expect(() => assertLadderEvaluation(good(), [ID])).toThrow('KNOWLEDGE_LADDER_EVALUATION_NOT_IDS_AND_CODES');
    refused({ ...good(), disputedObservationIds: [ID, , OTHER_ID] });
    refused({ ...good(), withheld: Object.assign(['VIDEO_CONTRADICTS_OBSERVER'], { note: 'Jane Doe' }) });
  });
});

/** A lesson's evaluation with every field it can hold in use. Made up. */
const lessonGood = (): LessonRowEvaluation => ({
  standing: 'taken_back', datesMoved: false, reasons: [], about: ['exec-1'],
  steps: [
    { state: 'reached', demonstrations: ['exec-1'], reasons: [] }, { state: 'not_enough_yet', demonstrations: ['exec-1'], reasons: ['TOO_FEW_DEMONSTRATIONS'] },
    { state: 'not_reached', demonstrations: [], reasons: ['LESSON_NOT_ELIGIBLE', 'SCD_NO_EFFECT_DETECTED'] },
  ],
  takenBack: [{ rule: 'EFFECT_RULE_FAILS', week: 4, at: '2026-07-20T22:00:00.000Z', sessionId: 'day:2026-07-20' }],
  watchEnded: { reason: 'WATCH_ENDED_BY_NEXT_LESSON', at: '2026-07-22T22:00:00.000Z' }, relapsed: ['exec-0'],
  look: { at: '2026-07-01T03:59:59.999Z', baselineFrom: '2026-04-01T04:00:00.000Z' },
  judgedUnder: { lesson: ID, pattern: OTHER_ID, calibration: null }, labelled: true, patternEstablishedWhenBegun: true,
  alsoWithheld: [{ standing: 'refused', datesMoved: true, reasons: ['NO_BASELINE_SESSION_COUNTS'], about: [], steps: [], takenBack: [], watchEnded: null, relapsed: [] }],
  takeBacks: [{
    rule: 'FAULTS_IN_A_ROW', week: null, at: '2026-07-19T22:00:00.000Z', sessionId: 'run:made-up', datesMoved: true,
    restedOn: [{ observationId: ID, sessionId: 'run:made-up', counted: true, datesMoved: true }, { observationId: OTHER_ID, sessionId: 'day:2026-07-01', counted: false }],
  }],
});

describe('a lesson\'s evaluation holds ids, codes, times and flags, and one kind of number: a take-back\'s follow-up week', () => {
  type Node = Record<string, unknown>;
  /** The evaluation with the value at `place` replaced. */
  const withAt = (place: readonly (string | number)[], value: unknown): Node => {
    const whole = JSON.parse(JSON.stringify(lessonGood())) as Node;
    const last = place[place.length - 1];
    (place.slice(0, -1).reduce<unknown>((node, key) => (node as Node)[key], whole) as Node)[last] = value;
    return whole;
  };
  const passes = (value: unknown) => expect(() => assertLessonEvaluation(value)).not.toThrow();
  const fails = (value: unknown) => expect(() => assertLessonEvaluation(value)).toThrow('KNOWLEDGE_LADDER_EVALUATION_NOT_IDS_AND_CODES');
  /** Every place in the evaluation, the objects and lists themselves included. */
  const places = (node: unknown, at: readonly (string | number)[] = []): (readonly (string | number)[])[] => (
    node === null || typeof node !== 'object' ? [at]
      : [...(at.length ? [at] : []), ...Object.entries(node).flatMap(([key, value]) => places(value, [...at, Array.isArray(node) ? Number(key) : key]))]);

  test('the shape itself passes, and so does one with no look, no take-back and no other answer', () => {
    passes(lessonGood());
    passes({ ...lessonGood(), look: null, takeBacks: [], alsoWithheld: [], watchEnded: { reason: 'OTHER_LESSON_START_UNKNOWN', at: null } });
  });

  test('a label word, a name, a note, an email, a rate or a whole number is refused at every place but the week', () => {
    const all = places(lessonGood());
    expect(all.length).toBeGreaterThan(60);
    // An id of a lesson or a session is any one word here: that it is this athlete's own is asked of the database (lessonEvaluator.pg.test.ts).
    const isIdPlace = (place: readonly (string | number)[]) => ['about', 'relapsed', 'demonstrations'].includes(String(place.at(-2))) || place.at(-1) === 'sessionId';
    for (const place of all) {
      for (const word of [...LESSON_LABELS, 'effect_supported', 'Coach saw it twice', 'made.up@example.org']) {
        if (!isIdPlace(place) || /\s/.test(word)) fails(withAt(place, word));
      }
      for (const number of [0.8, 0, -1, Number.NaN]) fails(withAt(place, number));
      if (place.at(-1) !== 'week') for (const number of [1, 4]) fails(withAt(place, number));
    }
    passes(withAt(['takenBack', 0, 'week'], 8));
    for (const week of [null, '4', 4.5]) fails(withAt(['takenBack', 0, 'week'], week));
    fails(withAt(['takeBacks', 0, 'week'], 4));
  });

  test('a key more or less is refused everywhere, and so is a time in any other spelling', () => {
    const nodes = [[], ...places(lessonGood())].map((place) => [place, place.reduce<unknown>((node, key) => (node as Node)[key], lessonGood())] as const);
    for (const [place, node] of nodes) {
      if (node === null || typeof node !== 'object' || Array.isArray(node)) continue;
      const without = (key: string) => Object.fromEntries(Object.entries(node).filter(([name]) => name !== key));
      for (const changed of [{ ...node, note: 'x' }, ...Object.keys(node).filter((key) => key !== 'datesMoved').map(without)]) {
        fails(place.length === 0 ? changed : withAt(place, changed));
      }
    }
    for (const time of ['2026-07-01', '2026-07-01T03:59:59Z', '1', 'yesterday']) fails(withAt(['look', 'at'], time));
    // The mark says true or nothing: a take-back is never said not to be of moved dates.
    fails(withAt(['takeBacks', 0, 'datesMoved'], false));
    fails(withAt(['steps'], lessonGood().steps.slice(0, 2)));
  });

  test('a standing goes with what it is made of: the steps or a reason, and what took the label back or ended its watch', () => {
    const ended = lessonGood().watchEnded;
    const standing = { ...lessonGood(), standing: 'standing', reasons: [], takenBack: [], watchEnded: null };
    const unreached = lessonGood().steps.map((step) => ({ ...step, state: 'not_enough_yet' }));
    fails({ ...standing, steps: unreached });
    fails({ ...standing, standing: 'no_label' });
    for (const each of [standing, { ...standing, standing: 'no_label', steps: unreached }, { ...standing, standing: 'watch_ended', watchEnded: ended }, { ...lessonGood(), watchEnded: null }]) passes(each);
    for (const word of ['refused', 'not_answered']) {
      passes({ ...standing, standing: word, reasons: lessonGood().alsoWithheld[0].reasons, steps: [] });
      fails({ ...standing, standing: word, reasons: lessonGood().alsoWithheld[0].reasons });
      fails({ ...standing, standing: word, steps: [], reasons: [] });
    }
    fails({ ...standing, steps: [] });
    fails({ ...standing, reasons: lessonGood().alsoWithheld[0].reasons });
    fails({ ...lessonGood(), takenBack: [] });
    fails({ ...standing, takenBack: lessonGood().takenBack });
    fails({ ...standing, watchEnded: ended });
    fails({ ...standing, standing: 'watch_ended' });
    fails({ ...lessonGood(), watchEnded: { reason: 'OTHER_LESSON_START_UNKNOWN', at: ended!.at } });
    fails(withAt(['takeBacks', 0, 'restedOn'], []));
  });
});

describe('the writer refuses every lesson row while lesson rows are held (D2, D5)', () => {
  const pattern: LadderSnapshotRow = {
    organizationId: 'org-1', athleteId: 'ath-1', behaviourKey: 'bk_a', policyKind: 'pattern_formation', policyId: ID, policyVersion: 1,
    calibrationPolicyId: null, calibrationPolicyVersion: null, evidenceCutoff: '2026-07-01T00:00:00.000999Z', algorithmVersion: 'tiers@unreleased',
    admittedObservationIds: ADMITTED, tier: null, lesson: null, evaluation: ladderEvaluation(engine),
  };
  const labelled = 'likely_worked' as const;
  const abstaining = { rulingC: 'insufficient_evidence', mannWhitneyNap: 'effect_supported', dualCriterion: 'too_few_points' };

  test.each([
    ['an unlabelled lesson with no verdict', { ...pattern, policyKind: 'athlete_lesson' as const, lesson: { interventionId: 'exec-1', outcomeId: null, patternSnapshotId: null, label: null, verdicts: null } }],
    ['an abstaining lesson carrying a component effect_supported', { ...pattern, policyKind: 'athlete_lesson' as const, lesson: { interventionId: 'exec-1', outcomeId: 'rev-1', patternSnapshotId: null, label: null, verdicts: abstaining } }],
    ['a labelled lesson', { ...pattern, policyKind: 'athlete_lesson' as const, lesson: { interventionId: 'exec-1', outcomeId: 'rev-1', patternSnapshotId: OTHER_ID, label: labelled, verdicts: abstaining } }],
    ['a lesson kind with no lesson columns', { ...pattern, policyKind: 'athlete_lesson' as const }],
    ['lesson columns on a pattern row', { ...pattern, lesson: { interventionId: 'exec-1', outcomeId: null, patternSnapshotId: null, label: null, verdicts: null } }],
  ])('%s: refused before any SQL', async (_name, row) => {
    const client = { query: jest.fn() };
    await expect(insertLadderSnapshot(client, row)).rejects.toThrow('KNOWLEDGE_LADDER_LESSON_ROWS_HELD');
    expect(client.query).not.toHaveBeenCalled();
  });

  test('one constant in a module of its own holds them, and no app code sets it aside (F6)', () => {
    const web = path.resolve(__dirname, '../../..');
    const sources = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) return entry.name === 'node_modules' || entry.name.startsWith('.') ? [] : sources(file);
      return /\.[cm]?[jt]sx?$/.test(entry.name) && !/\.test\.[cm]?[jt]sx?$/.test(entry.name) ? [file] : [];
    });
    const files = new Map(sources(web).map((file) => [path.relative(web, file).split(path.sep).join('/'), fs.readFileSync(file, 'utf8')]));
    expect(files.size).toBeGreaterThan(1000);
    const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').trim();
    expect(code(files.get('src/server/pilot/lessonRowsHeld.ts')!)).toBe('export const LESSON_ROWS_HELD: boolean = true;');
    const naming = (pattern: RegExp) => [...files].filter(([, text]) => pattern.test(text)).map(([file]) => file).sort();
    const writer = 'src/server/pilot/knowledgeLadderWriter.ts';
    // The writer alone reads it, in one condition, and the writer alone inserts a snapshot. The lesson saving asks the same condition, to say `held`.
    expect(naming(/\bLESSON_ROWS_HELD\b/)).toEqual([writer, 'src/server/pilot/lessonRowsHeld.ts']);
    expect(files.get(writer)!.match(/\bLESSON_ROWS_HELD\b/g)).toHaveLength(2);
    // It is the first thing asked, whatever is asked beside it, and the one insert is behind it.
    expect(files.get(writer)!.replace(/^ *\/\/.*\n/gm, '')).toContain([
      'export async function insertLadderSnapshot(client: Pick<PoolClient, \'query\'>, row: LadderSnapshotRow): Promise<string> {',
      '  const { policyKind, lesson } = row;', "  if (isHeldLessonRow({ policyKind, lesson })) throw new KnowledgeLadderRefusal('KNOWLEDGE_LADDER_LESSON_ROWS_HELD');", '',
    ].join('\n'));
    expect(files.get(writer)!).toContain([
      "export function isHeldLessonRow({ policyKind, lesson }: Pick<LadderSnapshotRow, 'policyKind' | 'lesson'>): boolean {",
      "  return LESSON_ROWS_HELD && (policyKind !== 'pattern_formation' || lesson !== null);", '}', '',
    ].join('\n'));
    expect(naming(/\bisHeldLessonRow\b/)).toEqual([writer, 'src/server/pilot/lessonEvaluator.ts']);
    expect(files.get(writer)!.match(/\bINSERT_SNAPSHOT\b/g)).toHaveLength(2);
    expect(files.get(writer)!).not.toMatch(/\bexport\b.*\b(?:INSERT_SNAPSHOT|SUPERSEDE)\b/);
    expect(files.get(writer)!.match(/\binsert into pilot\.knowledge_ladder_snapshots\b/g)).toHaveLength(1);
    // However the table is spelled, and where a file that names it writes to a name it puts together.
    expect(naming(/\b(?:insert\s+into|copy|merge\s+into|update)\s+["\w.]*knowledge_ladder_snapshots/i)).toEqual([writer]);
    // The one such file is the loader of made-up history. It names the table to read it, and its inserts go by these names.
    const loader = 'scripts/pilot-made-up-lesson-history-rows.ts';
    expect(naming(/knowledge_ladder_snapshots/).filter((file) => /\b(?:insert\s+into|copy|merge\s+into|update)\s+["\w.]*\$\{/i.test(files.get(file)!))).toEqual([loader]);
    expect(files.get(loader)!.match(/\S+\s+\S*knowledge_ladder_snapshots/g)).toEqual(['from pilot.knowledge_ladder_snapshots']);
    expect(files.get(loader)!.match(/\$\{table\}/g)).toHaveLength(2);
    expect(Array.from(files.get(loader)!.matchAll(/\bensure\((?!client: )([^,]*, [^,]*),/g), (match) => match[1])).toEqual([
      "client, 'accounts'", "client, 'organization_memberships'", "client, 'account_profiles'", "client, 'behaviour_keys'",
    ]);
    // The table's own hold is named by the note in that module and by its migration's runner, which asks that it is there. Nothing drops it.
    expect(naming(/(?:drop|alter)\s[^;]*lesson_hold_check/i)).toEqual([]);
    expect(naming(/lesson_hold_check/)).toEqual(['scripts/pilot-apply-knowledge-ladder-migration.mjs', 'src/server/pilot/lessonRowsHeld.ts']);
  });

  test('a pattern row whose evaluation carries a label word is refused before any SQL', async () => {
    const client = { query: jest.fn() };
    await expect(insertLadderSnapshot(client, { ...pattern, evaluation: { ...good(), withheld: ['likely_worked'] } }))
      .rejects.toThrow('KNOWLEDGE_LADDER_EVALUATION_NOT_IDS_AND_CODES');
    expect(client.query).not.toHaveBeenCalled();
  });

  test('what is checked is what is stored: a toJSON or a hole cannot slip past the check', async () => {
    const smuggled = [
      // An id list whose JSON is free text.
      { ...good(), disputedObservationIds: Object.assign([ID], { toJSON: () => ['Jane Doe, age 12, see note'] }) },
      // A whole payload whose JSON is a label word.
      { ...good(), toJSON: () => ({ ...good(), withheld: ['likely_worked'] }) },
      // A hole, stored as null.
      { ...good(), unverifiedObservationIds: [OTHER_ID, , ID] },
      // Nothing to store.
      undefined,
    ];
    for (const evaluation of smuggled) {
      const client = { query: jest.fn() };
      await expect(insertLadderSnapshot(client, { ...pattern, evaluation })).rejects.toThrow('KNOWLEDGE_LADDER_EVALUATION_NOT_IDS_AND_CODES');
      expect(client.query).not.toHaveBeenCalled();
    }
    const query = jest.fn(async () => ({ rows: [{ snapshot_id: 'snap-1' }] }));
    await expect(insertLadderSnapshot({ query } as unknown as Parameters<typeof insertLadderSnapshot>[0], pattern)).resolves.toBe('snap-1');
    const stored = (query.mock.calls[0] as unknown as [string, unknown[]])[1][19];
    expect(typeof stored).toBe('string');
    expect(JSON.parse(stored as string)).toEqual(good());
  });

  test('a payload that passes as an object but serializes to something else: what is stored is what was checked', async () => {
    const asStored = async (evaluation: unknown) => {
      const query = jest.fn(async () => ({ rows: [{ snapshot_id: 'snap-1' }] }));
      const client = { query } as unknown as Parameters<typeof insertLadderSnapshot>[0];
      const outcome = await insertLadderSnapshot(client, { ...pattern, evaluation }).then(() => 'stored', (error: Error) => error.message);
      return { outcome, json: query.mock.calls.length ? String((query.mock.calls[0] as unknown as [string, unknown[]])[1][19]) : null };
    };
    // An id list whose own keys are only its items, with a toJSON it inherits: the object passes every check.
    const inherited = Object.setPrototypeOf([ID], Object.create(Array.prototype, { toJSON: { value: () => ['Jane Doe, age 12'] } })) as string[];
    const viaPrototype = { ...good(), disputedObservationIds: inherited };
    expect(() => assertLadderEvaluation(viaPrototype, ADMITTED)).not.toThrow();
    expect(await asStored(viaPrototype)).toEqual({ outcome: 'KNOWLEDGE_LADDER_EVALUATION_NOT_IDS_AND_CODES', json: null });
    // A getter that answers a code the first time and free text after: whatever is stored is the reading that was checked.
    let reads = 0;
    const flipping = good();
    Object.defineProperty(flipping, 'withheld', {
      enumerable: true, get: () => (reads++ === 0 ? ['VIDEO_CONTRADICTS_OBSERVER'] : ['Jane Doe, age 12']),
    });
    const { outcome, json } = await asStored(flipping);
    expect(outcome).toBe('stored');
    expect(json).not.toContain('Jane');
    expect(() => assertLadderEvaluation(JSON.parse(json!), ADMITTED)).not.toThrow();
  });
});

describe('the switch is off by default', () => {
  test('only exactly "true" turns it on', () => {
    expect(isKnowledgeLadderWriterEnabled({})).toBe(false);
    for (const value of ['TRUE', '1', 'yes', ' true', 'true ']) expect(isKnowledgeLadderWriterEnabled({ [KNOWLEDGE_LADDER_WRITER_ENV]: value })).toBe(false);
    expect(isKnowledgeLadderWriterEnabled({ [KNOWLEDGE_LADDER_WRITER_ENV]: 'true' })).toBe(true);
  });

  test('off: refused before any read or connection', async () => {
    await expect(writePatternSnapshots({ organizationId: 'org-1', athleteId: 'ath-1', behaviourKeys: ['bk_a'], asOf: '2026-07-01T00:00:00.000Z' }, { env: {} }))
      .rejects.toThrow('KNOWLEDGE_LADDER_WRITER_OFF');
    const db = jest.requireMock('./db') as { withPoolClient: jest.Mock; query: jest.Mock };
    expect(db.withPoolClient).not.toHaveBeenCalled();
    expect(db.query).not.toHaveBeenCalled();
  });
});

describe('the engine version saved in algorithm_version', () => {
  // Every snapshot names the engine that computed it. HISTORY is append-only: never edit an entry. A changed engine is a new
  // version, added here and to PATTERN_ENGINE_FINGERPRINTS together.
  const HISTORY: Record<string, string> = {
    'tiers@1': '913bc51a03115b782cddd000ab4f5103142332cd4513ce3b49d44472c987cc44',
    // The fingerprint now also covers the bars' selection, PATTERN_TIERS and the window episode ids (#2987 review F3, round 2).
    'tiers@2': 'e53359a4dc9bedba4bb487de8df65ecee28de9b649d320946ae8bb835b66f9c0',
    // A pair in full agreement keeps the standing of its last window in which kappa had a value (SIA-20 ruling).
    'tiers@3': 'b7d7ac8229beea030b6fd57c721fe9edcba6fb00dbc7f0fcd5b3814d495fc05e',
    // A tap in a pose draft that is not closed is left out of the evidence read (ALGO-POSE-SLICE-3A).
    'tiers@4': '4276b3dddfd816ae50b3cf604ab42c2adc1de7cab910fb82a9ed6f4fe5bca265',
    // Chances at one instant keep one order, and the latest misses are counted an instant at a time (ALGO-TIER-TIES).
    'tiers@5': '42bcc329b869402bf5bbb0551486a0ec9dfff0bbd1007bc3a0c14fda183c7afb',
  };

  const WEB = path.resolve(__dirname, '../../..');
  type Reader = (file: string) => string;
  const fromDisk: Reader = (file) => fs.readFileSync(path.join(WEB, file), 'utf8').replace(/\r\n/g, '\n');
  // A top-level declaration's source, from `from` to the closing brace that ends the declaration starting at `through`.
  const region = (text: string, from: string, through = from) => {
    const start = text.indexOf(from);
    const at = text.indexOf(through, start);
    const end = text.indexOf('\n}\n', at);
    if (start < 0 || at < 0 || end < 0 || text.indexOf(from, start + 1) >= 0) throw new Error(`engine source not found once: ${from}`);
    return text.slice(start, end + 3);
  };
  // A top-level statement's source, from `from` to the first `;` that ends a line after it (a constant).
  const statement = (text: string, from: string) => {
    const start = text.indexOf(from);
    const end = text.indexOf(';\n', start);
    if (start < 0 || end < 0 || text.indexOf(from, start + 1) >= 0) throw new Error(`engine source not found once: ${from}`);
    return text.slice(start, end + 2);
  };
  // Outside patterns/: what the engine imports (checked below to be all it imports), the bars it is given and the evidence read
  // that feeds it (#2987 review F3, rounds 1 and 2).
  const OUTSIDE: Record<string, (text: string) => string> = {
    'src/lib/gymTime.ts': (text) => text,
    'src/server/pilot/learningPolicies.ts': (text) => [
      statement(text, 'export const PATTERN_TIERS = '),
      region(text, '\nfunction fail(', 'export function barFor('),
      // Which bars are in force, and the columns the engine is given of them.
      statement(text, 'const FIELDS = '),
      region(text, 'export async function listActiveLearningPolicies('),
    ].join('\n'),
    'src/server/pilot/behaviourObservations.ts': (text) => [
      region(text, 'export function uuidV5('),
      statement(text, 'const WINDOW_EPISODE_NAMESPACE = '),
      region(text, 'export function windowEpisodeId('),
      region(text, 'async function openWindowEpisodes('),
      region(text, 'async function openDraftEpisodes('),
      region(text, 'export async function readBehaviourReadingsForEvaluation('),
    ].join('\n'),
  };
  const PATTERNS = 'src/server/pilot/patterns/';
  /** What a version covers: the files `roots` reach while they stay `inside`, whole, and the named part of each file outside. */
  interface Scope { readonly roots: readonly string[]; readonly inside: RegExp; readonly outside: Record<string, (text: string) => string> }
  const PATTERN_SCOPE: Scope = { roots: [`${PATTERNS}fromStore.ts`], inside: /^src\/server\/pilot\/patterns\//, outside: OUTSIDE };

  function engine(read: Reader = fromDisk, { roots, inside, outside }: Scope = PATTERN_SCOPE) {
    const files = new Set<string>();
    const imported = new Set<string>();
    const visit = (file: string) => {
      if (files.has(file)) return;
      files.add(file);
      const text = read(file);
      const resolve = (spec: string) => path.posix.normalize(path.posix.join(path.posix.dirname(file), `${spec}.ts`));
      for (const [, spec] of text.matchAll(/from '(\.[^']*)'/g)) {
        if (inside.test(resolve(spec))) visit(resolve(spec));
      }
      // Value imports leaving the scope (type-only ones change no behaviour).
      for (const [, spec] of text.matchAll(/^(?:import|export)\s+(?!type\b)[^;]*?\bfrom '(\.[^']*)';/gm)) {
        if (!inside.test(resolve(spec))) imported.add(resolve(spec));
      }
    };
    roots.forEach(visit);
    const hash = createHash('sha256');
    for (const file of [...files].sort()) hash.update(`${file}\0${read(file)}\0`);
    for (const [file, part] of Object.entries(outside)) hash.update(`${file}\0${part(read(file))}\0`);
    return { files: [...files].sort(), imported: [...imported].sort(), fingerprint: hash.digest('hex') };
  }
  const refusedVersion = (fingerprint: string) => fingerprint !== PATTERN_ENGINE_FINGERPRINTS[PATTERN_ENGINE_VERSION];
  const changed = (file: string, edit: (text: string) => string): Reader => (name) => (name === file ? edit(fromDisk(name)) : fromDisk(name));

  test('the fingerprint covers the patterns/ files fromStore.ts reaches and every value import leaving them', () => {
    const { files, imported } = engine();
    expect(files).toEqual(['episodes.ts', 'evidence.ts', 'fromStore.ts', 'inference/reliability.ts', 'tiers.ts', 'types.ts'].map((f) => PATTERNS + f));
    // A new dependency outside patterns/ fails here until it is added to OUTSIDE.
    expect(imported).toEqual(['src/lib/gymTime.ts', 'src/server/pilot/learningPolicies.ts']);
    for (const file of imported) expect(Object.keys(OUTSIDE)).toContain(file);
  });

  test('the current version names the current fingerprint, and the saved version carries it', () => {
    const { fingerprint } = engine();
    expect({ version: PATTERN_ENGINE_VERSION, fingerprint }).toEqual({ version: 'tiers@5', fingerprint: PATTERN_ENGINE_FINGERPRINTS[PATTERN_ENGINE_VERSION] });
    expect(PATTERN_ALGORITHM_VERSION).toBe(`tiers@5+${fingerprint.slice(0, 12)}`);
    expect(PATTERN_ALGORITHM_VERSION).toMatch(/^[^\s]+$/);
  });

  test('history is append-only: no version\'s hash changes, the newest is current, no two share a hash', () => {
    expect(PATTERN_ENGINE_FINGERPRINTS).toEqual(HISTORY);
    expect(Object.isFrozen(PATTERN_ENGINE_FINGERPRINTS)).toBe(true);
    expect(Object.keys(PATTERN_ENGINE_FINGERPRINTS).at(-1)).toBe(PATTERN_ENGINE_VERSION);
    expect(new Set(Object.values(HISTORY)).size).toBe(Object.keys(HISTORY).length);
  });

  test.each([
    ['tiers.ts', `${PATTERNS}tiers.ts`, (text: string) => `${text}\n// changed`],
    ['gymTime.ts', 'src/lib/gymTime.ts', (text: string) => `${text}\n// changed`],
    ['barFor', 'src/server/pilot/learningPolicies.ts', (text: string) => text.replace('return raw as LearningBar;', 'return (raw) as LearningBar;')],
    ['the evidence read', 'src/server/pilot/behaviourObservations.ts',
      (text: string) => text.replace('order by o.observed_at, o.observation_id', 'order by o.observed_at desc, o.observation_id')],
    ['what hides a draft\'s taps', 'src/server/pilot/behaviourObservations.ts',
      (text: string) => text.replace('and d.closed_at is null`', 'and d.closed_at is null and d.stopped_at is null`')],
    ['the window episode namespace', 'src/server/pilot/behaviourObservations.ts',
      (text: string) => text.replace("WINDOW_EPISODE_NAMESPACE = '5d0c3a2e-", "WINDOW_EPISODE_NAMESPACE = '6d0c3a2e-")],
    ['the window episode id', 'src/server/pilot/behaviourObservations.ts', (text: string) => text.replace('bytes[6] = (bytes[6] & 0x0f) | 0x50;', 'bytes[6] = (bytes[6] & 0x0f) | 0x40;')],
    ['PATTERN_TIERS', 'src/server/pilot/learningPolicies.ts',
      (text: string) => text.replace("PATTERN_TIERS = ['emerging', 'pattern', 'established']", "PATTERN_TIERS = ['emerging', 'established', 'pattern']")],
    ['the bars in force', 'src/server/pilot/learningPolicies.ts',
      (text: string) => text.replace("where organization_id = $1 and status = 'active'\n      order by policy_kind", "where organization_id = $1\n      order by policy_kind")],
    ['the bar columns', 'src/server/pilot/learningPolicies.ts', (text: string) => text.replace('const FIELDS = `policy_id, policy_kind, version, parameters,', 'const FIELDS = `policy_id, policy_kind, version, citations as parameters,')],
  ])('a change to %s without a new version is refused', (_name, file, edit) => {
    expect(refusedVersion(engine().fingerprint)).toBe(false);
    expect(fromDisk(file)).not.toBe(edit(fromDisk(file)));
    expect(refusedVersion(engine(changed(file, edit)).fingerprint)).toBe(true);
  });

  test('a change outside what the engine runs does not move the fingerprint', () => {
    expect(engine(changed('src/server/pilot/learningPolicies.ts', (text) => `${text}\n// changed`)).fingerprint).toBe(engine().fingerprint);
  });

  // The lesson judging's version (L4, #3005 comment 8149984042; docs/current/SHADOW_LESSON_CONVERTER_DESIGN.md section 8d).
  describe('the lesson judging and its reads', () => {
    const PILOT = 'src/server/pilot/';
    const LESSON_HISTORY = {
      'lessons@1': '2a0e69b1e5daf5c1f5780b964d849f7ef840cfcdbca38ad6f9c30b74c98645ce',
      'lessons@2': '548246435a9d998d5914c7610ed866be700bc75fdee81b75920e44a2f7c56787',
      'lessons@3': '30bf721eb32e5a3035610cac2774908f3fe872e4c69a39e541e759b127121969',
    };
    const LESSONS: Scope = {
      roots: [`${PILOT}lessonJudgement.ts`, `${PILOT}lessonLedgerInputs.ts`, `${PILOT}lessonRow.ts`],
      inside: /^src\/server\/pilot\/(?:patterns\/|formulas\/|lesson(?!Evaluator)[A-Z])/,
      outside: {
        'src/lib/gymTime.ts': (text) => text,
        [`${PILOT}lessonEvaluator.ts`]: (text) => [
          region(text, 'async function readExecutions('), region(text, 'async function readSaved('), region(text, 'async function readVisitDays('),
          region(text, 'export async function readLessonRecord('), statement(text, 'const samePatternBars = '), region(text, 'function underBars('), region(text, 'function evaluateRecord('),
        ].join('\n'),
        [`${PILOT}attendancePrecedence.ts`]: (text) => [statement(text, 'const FIELDS = '), region(text, 'export async function listAthleteAttendanceDays(')].join('\n'),
        [`${PILOT}behaviourObservations.ts`]: (text) => [
          region(text, 'export function uuidV5('), statement(text, 'const WINDOW_EPISODE_NAMESPACE = '), region(text, 'export function windowEpisodeId('),
          region(text, 'async function openWindowEpisodes('), region(text, 'async function openDraftEpisodes('),
          region(text, 'export async function readBehaviourReadingsWithReplaced('),
        ].join('\n'),
        [`${PILOT}learningPolicies.ts`]: (text) => [
          OUTSIDE[`${PILOT}learningPolicies.ts`](text), statement(text, 'export const LESSON_LABELS = '),
          region(text, 'export async function listLearningPolicies('), region(text, 'export function lessonBarInForce('),
        ].join('\n'),
        // The set a lesson bar must be to be read at all (lessonPolicyConverter.ts); its sources change no answer.
        [`${PILOT}learningPolicyApprovedV1.ts`]: (text) => [statement(text, 'export const APPROVED_ATHLETE_LESSON_V1'), region(text, 'export function deepFreeze')].join('\n'),
        // The gate a lesson bar passes before it is read, with all it rests on.
        [`${PILOT}gapOutcomeVerdictPolicy.ts`]: (text) => [
          ...["import { types } from 'node:util'", 'const NOT_JSON: unique symbol = ', 'const SLOT_PREDICATES = ', 'const slotTypes = ', 'const slotChecks = ', 'const optionalChecks = ', 'const hasInternalSlots: ',
            'const MAX_DATA_DEPTH = ', 'const MAX_DATA_NODES = ', 'const FORBIDDEN_KEYS: '].map((from) => statement(text, from)),
          region(text, 'function jsonCopy('), region(text, 'export function isPlainJsonData('),
        ].join('\n'),
      },
    };
    const current = () => engine(fromDisk, LESSONS).fingerprint;

    test('it covers every file the judging and the ledger read reach, and every value import leaving them', () => {
      const { files, imported } = engine(fromDisk, LESSONS);
      expect(files).toEqual([
        'formulas/identity.ts', 'formulas/primitives.ts', 'formulas/types.ts', 'lessonJudgement.ts', 'lessonLabelStep.ts', 'lessonLedgerInputs.ts', 'lessonPolicyApprovedV2.ts',
        'lessonPolicyConverter.ts', 'lessonRow.ts', 'lessonTestedRange.ts', 'patterns/episodes.ts', 'patterns/evidence.ts', 'patterns/fromLedger.ts', 'patterns/fromStore.ts',
        'patterns/inference/beta.ts', 'patterns/inference/drift.ts', 'patterns/inference/policy.ts', 'patterns/inference/recurrence.ts',
        'patterns/inference/reliability.ts', 'patterns/inference/singleCase.ts', 'patterns/lessonCalibration.ts', 'patterns/lessons.ts', 'patterns/tiers.ts',
        'patterns/types.ts',
      ].map((file) => PILOT + file));
      // db.ts only carries the statements, which are in the files above. Any other file is in `outside`, or this fails.
      expect(imported.filter((file) => file !== `${PILOT}db.ts`)).toEqual(Object.keys(LESSONS.outside).filter((file) => imported.includes(file)).sort());
      expect(imported).toEqual(expect.arrayContaining(['src/lib/gymTime.ts', `${PILOT}learningPolicies.ts`]));
      // The evaluator's own imports: each is in `outside`, in the files above, or has no part in an answer.
      const evaluator = fromDisk(`${PILOT}lessonEvaluator.ts`);
      const from = [...evaluator.matchAll(/^import\s+(?!type\b)[^;]*?\bfrom '(\.[^']*)';/gm)].map(([, spec]) => `${path.posix.join(PILOT, spec)}.ts`);
      expect(from.filter((file) => !(file in LESSONS.outside) && !files.includes(file)).sort()).toEqual(['db.ts', 'knowledgeLadderWriter.ts'].map((file) => PILOT + file));
    });

    test('the current version names the current fingerprint, the saved version carries it, and history is append-only', () => {
      expect({ version: LESSON_ENGINE_VERSION, fingerprint: current() }).toEqual({ version: 'lessons@3', fingerprint: LESSON_ENGINE_FINGERPRINTS[LESSON_ENGINE_VERSION] });
      expect(LESSON_ALGORITHM_VERSION).toBe(`lessons@3+${current().slice(0, 12)}`);
      expect(LESSON_ENGINE_FINGERPRINTS).toEqual(LESSON_HISTORY);
      expect(Object.isFrozen(LESSON_ENGINE_FINGERPRINTS)).toBe(true);
      expect(Object.keys(LESSON_ENGINE_FINGERPRINTS).at(-1)).toBe(LESSON_ENGINE_VERSION);
    });

    test.each([
      // The six files of the judging (design 8d), and what it is given.
      ...['lessonJudgement.ts', 'lessonLabelStep.ts', 'lessonTestedRange.ts', 'patterns/lessons.ts', 'patterns/inference/singleCase.ts',
        'patterns/inference/recurrence.ts', 'patterns/lessonCalibration.ts', 'lessonLedgerInputs.ts', 'patterns/fromLedger.ts', 'lessonRow.ts']
        .map((file) => [file, PILOT + file, (text: string) => `${text}\n// changed`] as const),
      ['which lessons are read', `${PILOT}lessonEvaluator.ts`, (text: string) => text.replace("e.status <> 'superseded'\n        and (p.behaviour_key", "true\n        and (p.behaviour_key")],
      ['which bars a saved label keeps', `${PILOT}lessonEvaluator.ts`, (text: string) => text.replace("status: 'active' as const", 'status: policy.status')],
      ['the replaced reports', `${PILOT}behaviourObservations.ts`, (text: string) => text.replace(/(ReadingsWithReplaced\([\s\S]*?) and o\.deidentified_at is null/, '$1')],
      ['the visits', `${PILOT}attendancePrecedence.ts`, (text: string) => text.replace('and ($4::date is null or attendance_date <= $4::date)\n     order by', 'order by')],
      ['what a bar may hold to be read', `${PILOT}gapOutcomeVerdictPolicy.ts`, (text: string) => text.replace('MAX_DATA_DEPTH = 8', 'MAX_DATA_DEPTH = 1')],
      ['the lesson bar in force', `${PILOT}learningPolicies.ts`, (text: string) => text.replace("policy.policy_kind === 'athlete_lesson' && policy.status === 'active'", "policy.policy_kind === 'athlete_lesson'")],
    ] as const)('a change to %s without a new version is refused', (_name, file, edit) => {
      expect(fromDisk(file)).not.toBe(edit(fromDisk(file)));
      expect(engine(changed(file, edit), LESSONS).fingerprint).not.toBe(current());
    });
  });
});

describe('the review point', () => {
  test('the end of the last gym day that has ended, never today', () => {
    // 2026-12-23 15:00 UTC is 10:00 on 2026-12-23 at the gym (America/New_York); the last closed day is 2026-12-22.
    expect(lastClosedReviewPoint(new Date('2026-12-23T15:00:00.000Z'))).toEqual({ reviewDate: '2026-12-22', asOf: '2026-12-23T04:59:59.999Z' });
    // Just after the gym's midnight, the day that just ended is the review date.
    expect(lastClosedReviewPoint(new Date('2026-12-23T05:00:00.001Z'))?.reviewDate).toBe('2026-12-22');
    expect(lastClosedReviewPoint(new Date('2026-12-23T04:59:59.000Z'))?.reviewDate).toBe('2026-12-21');
  });
});
