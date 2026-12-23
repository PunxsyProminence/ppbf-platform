// SHADOW build item 14, without a database: the payload restriction on `evaluation` (#2967 release gate 1), the lesson hold in
// the writer (D2, D5), the switch, and the review point. The database half is knowledgeLadderWriter.pg.test.ts.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { LESSON_LABELS } from './learningPolicies';
import {
  assertLadderEvaluation,
  insertLadderSnapshot,
  isKnowledgeLadderWriterEnabled,
  KNOWLEDGE_LADDER_WRITER_ENV,
  ladderEvaluation,
  lastClosedReviewPoint,
  PATTERN_ENGINE_VERSION,
  writePatternSnapshots,
  type LadderSnapshotRow,
} from './knowledgeLadderWriter';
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

const good = () => JSON.parse(JSON.stringify(ladderEvaluation(engine))) as Record<string, unknown>;
const refused = (value: unknown) => expect(() => assertLadderEvaluation(value)).toThrow('KNOWLEDGE_LADDER_EVALUATION_NOT_IDS_AND_CODES');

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
    expect(() => assertLadderEvaluation(payload)).not.toThrow();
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
});

describe('the writer refuses every lesson row until item 15 (D2, D5)', () => {
  const pattern: LadderSnapshotRow = {
    organizationId: 'org-1', athleteId: 'ath-1', behaviourKey: 'bk_a', policyKind: 'pattern_formation', policyId: ID, policyVersion: 1,
    calibrationPolicyId: null, calibrationPolicyVersion: null, evidenceCutoff: '2026-07-01T00:00:00.000999Z', algorithmVersion: 'tiers@unreleased',
    admittedObservationIds: [], tier: null, lesson: null, evaluation: ladderEvaluation(engine),
  };
  const abstaining = { rulingC: 'insufficient_evidence', mannWhitneyNap: 'effect_supported', dualCriterion: 'too_few_points' };

  test.each([
    ['an unlabelled lesson with no verdict', { ...pattern, policyKind: 'athlete_lesson' as const, lesson: { interventionId: 'exec-1', outcomeId: null, patternSnapshotId: null, label: null, verdicts: null } }],
    ['an abstaining lesson carrying a component effect_supported', { ...pattern, policyKind: 'athlete_lesson' as const, lesson: { interventionId: 'exec-1', outcomeId: 'rev-1', patternSnapshotId: null, label: null, verdicts: abstaining } }],
    ['a labelled lesson', { ...pattern, policyKind: 'athlete_lesson' as const, lesson: { interventionId: 'exec-1', outcomeId: 'rev-1', patternSnapshotId: OTHER_ID, label: 'likely_worked', verdicts: abstaining } }],
    ['a lesson kind with no lesson columns', { ...pattern, policyKind: 'athlete_lesson' as const }],
    ['lesson columns on a pattern row', { ...pattern, lesson: { interventionId: 'exec-1', outcomeId: null, patternSnapshotId: null, label: null, verdicts: null } }],
  ])('%s: refused before any SQL', async (_name, row) => {
    const client = { query: jest.fn() };
    await expect(insertLadderSnapshot(client, row)).rejects.toThrow('KNOWLEDGE_LADDER_LESSON_ROWS_HELD');
    expect(client.query).not.toHaveBeenCalled();
  });

  test('a pattern row whose evaluation carries a label word is refused before any SQL', async () => {
    const client = { query: jest.fn() };
    await expect(insertLadderSnapshot(client, { ...pattern, evaluation: { ...good(), withheld: ['likely_worked'] } }))
      .rejects.toThrow('KNOWLEDGE_LADDER_EVALUATION_NOT_IDS_AND_CODES');
    expect(client.query).not.toHaveBeenCalled();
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
  // Every snapshot names the engine that computed it. A change to patterns/fromStore.ts or any file under patterns/ it imports
  // changes this hash, and fails here until PATTERN_ENGINE_VERSION is bumped and both lines below are updated together.
  const ENGINE = { version: 'tiers@1', hash: 'd302563d228b191306da4de1f8fc0a4198a82392aa33ea1a97d29e0d80c9cbac' };

  test('pins the tier engine\'s files', () => {
    const dir = path.join(__dirname, 'patterns');
    const seen = new Set<string>();
    const visit = (file: string) => {
      if (seen.has(file)) return;
      seen.add(file);
      for (const [, spec] of fs.readFileSync(file, 'utf8').matchAll(/from '(\.[^']*)'/g)) {
        const target = path.resolve(path.dirname(file), `${spec}.ts`);
        if (target.startsWith(dir + path.sep) && fs.existsSync(target)) visit(target);
      }
    };
    visit(path.join(dir, 'fromStore.ts'));
    const files = [...seen].map((file) => path.relative(dir, file).split(path.sep).join('/')).sort();
    const hash = createHash('sha256');
    for (const file of files) hash.update(`${file}\0${fs.readFileSync(path.join(dir, file), 'utf8').replace(/\r\n/g, '\n')}\0`);
    expect(files).toEqual(['episodes.ts', 'evidence.ts', 'fromStore.ts', 'inference/reliability.ts', 'tiers.ts', 'types.ts']);
    expect({ version: PATTERN_ENGINE_VERSION, hash: hash.digest('hex') }).toEqual(ENGINE);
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
