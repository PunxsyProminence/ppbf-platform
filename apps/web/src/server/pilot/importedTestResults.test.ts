/**
 * TESTREC-1 (PR b, D1: an AI decision under Jason's 2026-12-11 words, not his own ruling).
 * One number for PP-T17, PP-T22 or PP-T29, with the unit the protocol's own text states.
 * Only ./db is mocked; the real module builds the real SQL.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

jest.mock('./db', () => ({ query: jest.fn(), queryOne: jest.fn() }));

import { query, queryOne } from './db';
import { PPBF_ASSESSMENT_PROTOCOLS } from './assessmentResults';
import { MOBILITY_PREFIX } from './mobilityTests';
import {
  IMPORTED_TESTS,
  IMPORTED_TEST_IDS,
  listImportedTestResults,
  listImportedTests,
  recordImportedTestResult,
} from './importedTestResults';

const mockQuery = jest.mocked(query);
const mockQueryOne = jest.mocked(queryOne);
const writer = { organizationId: 'org-1', accountId: 'acct-1', role: 'coach' };
const base = { athleteId: 'ath-1', protocolId: 'PP-T17', value: 88.5, administeredOn: '2026-12-01', today: '2026-12-10' };
const SAVED = {
  assessment_id: 'a1', protocol_id: 'PP-T17', protocol_version: 1, result: { value: 88.5, unit: 'mm' },
  administered_on: '2026-12-01', created_at: '2026-12-01T10:00:00Z', test_name: 'Sum of 7 skinfolds',
};

beforeEach(() => {
  jest.resetAllMocks();
  mockQueryOne.mockResolvedValue({ athlete_id: 'ath-1' });
  mockQuery.mockResolvedValue([SAVED]);
});

describe('imported test: the table', () => {
  test('imported test: exactly the three agreed tests, each unit quoted from the protocol text in the seed file', () => {
    expect(IMPORTED_TEST_IDS).toEqual(['PP-T17', 'PP-T22', 'PP-T29']);
    const seed = readFileSync(path.join(__dirname, '../../../seed-data/assessment-catalog/seed_assessment_protocols.csv'), 'utf8');
    for (const spec of IMPORTED_TESTS) {
      const start = seed.indexOf(`,${spec.protocol_id},`);
      expect(start).toBeGreaterThan(0);
      const next = seed.indexOf(',PP-T', start + 1);
      expect(seed.slice(start, next)).toContain(spec.unit_phrase);
    }
    expect(IMPORTED_TESTS.map((t) => t.unit)).toEqual(['mm', 'm/s', 'km/h']);
  });
});

describe('imported test: recording', () => {
  test('imported test: writes one row in one statement, with the unit from the table and the version of the gym\'s active row', async () => {
    const result = await recordImportedTestResult(writer, base);
    expect(result).toMatchObject({ protocol_id: 'PP-T17', protocol_version: 1, value: 88.5, unit: 'mm', administered_on: '2026-12-01' });
    expect(mockQuery).toHaveBeenCalledTimes(1);
    const [sql, params] = mockQuery.mock.calls[0];
    expect(String(sql)).toContain('insert into pilot.assessments');
    expect(String(sql)).toContain('and active');
    expect(params).toEqual(['org-1', 'ath-1', 'acct-1', 88.5, 'mm', '2026-12-01', 'coach', '', 'PP-T17', expect.any(String)]);
  });

  test('imported test: a unit sent by the client is ignored', async () => {
    await recordImportedTestResult(writer, { ...base, unit: 'cm' } as never);
    expect(mockQuery.mock.calls[0][1]).toContain('mm');
    expect(mockQuery.mock.calls[0][1]).not.toContain('cm');
  });

  test.each([
    ['a left-out test (body mass)', 'PP-T16'], ['a left-out test (several numbers)', 'PP-T10'], ['the jump already recorded', 'PP-T20'],
    ['a mobility test', 'ppbf-mobility-hip-ir'], ['nothing', undefined], ['a number', 17],
  ])('imported test: %s is refused and nothing is written', async (_label, protocolId) => {
    await expect(recordImportedTestResult(writer, { ...base, protocolId })).rejects.toMatchObject({ code: 'IMPORTED_TEST_INVALID' });
    expect(mockQuery).not.toHaveBeenCalled();
    expect(mockQueryOne).not.toHaveBeenCalled();
  });

  test.each([[0], [-4], [500.01], [Number.NaN], ['88'], [null], [Infinity]])(
    'imported test: the value %p is refused as a typing slip, with the limit and no health or performance wording',
    async (value) => {
      const error = await recordImportedTestResult(writer, { ...base, value }).catch((e: Error) => e);
      expect(error).toMatchObject({ code: 'IMPORTED_VALUE_INVALID' });
      expect((error as Error).message).toMatch(/typing slip.*mm.*500/);
      expect((error as Error).message).not.toMatch(/healthy|unhealthy|normal|low|high|good|bad|risk|fat|weight/i);
      expect(mockQuery).not.toHaveBeenCalled();
    },
  );

  test('imported test: each test has its own bound', async () => {
    await expect(recordImportedTestResult(writer, { ...base, protocolId: 'PP-T22', value: 10.5 })).rejects.toMatchObject({ code: 'IMPORTED_VALUE_INVALID' });
    await expect(recordImportedTestResult(writer, { ...base, protocolId: 'PP-T29', value: 31 })).rejects.toMatchObject({ code: 'IMPORTED_VALUE_INVALID' });
    await recordImportedTestResult(writer, { ...base, protocolId: 'PP-T22', value: 1.93 });
    expect(mockQuery.mock.calls[0][1]).toEqual(expect.arrayContaining([1.93, 'm/s']));
  });

  test.each([['a future date', '2026-12-11', 'ASSESSMENT_DATE_FUTURE'], ['not a date', 'yesterday', 'ASSESSMENT_DATE_INVALID']])(
    'imported test: %s is refused and nothing is written', async (_l, administeredOn, code) => {
      await expect(recordImportedTestResult(writer, { ...base, administeredOn })).rejects.toMatchObject({ code });
      expect(mockQuery).not.toHaveBeenCalled();
    });

  test('imported test: a note over 500 characters is refused', async () => {
    await expect(recordImportedTestResult(writer, { ...base, note: 'x'.repeat(501) })).rejects.toMatchObject({ code: 'ASSESSMENT_NOTE_TOO_LONG' });
  });

  test('imported test: a test the gym has not loaded writes nothing and says so', async () => {
    mockQuery.mockResolvedValue([]);
    await expect(recordImportedTestResult(writer, base)).rejects.toMatchObject({ code: 'IMPORTED_TEST_NOT_LOADED' });
  });

  test('imported test: an athlete who is not a live athlete of the gym is refused before the write', async () => {
    mockQueryOne.mockResolvedValue(null);
    await expect(recordImportedTestResult(writer, base)).rejects.toThrow('Forbidden');
    expect(mockQuery).not.toHaveBeenCalled();
  });
});

describe('imported test: reading', () => {
  test('imported test: the list marks a test this gym has not loaded, with no box to fill', async () => {
    mockQuery.mockResolvedValue([{ protocol_id: 'PP-T22', name: 'Drop jump reactive strength index (RSI)', protocol_summary: 'text' }]);
    const tests = await listImportedTests('org-1');
    expect(tests.map((t) => [t.protocol_id, t.loaded, t.unit])).toEqual([['PP-T17', false, 'mm'], ['PP-T22', true, 'm/s'], ['PP-T29', false, 'km/h']]);
    expect(mockQuery.mock.calls[0][1]).toEqual(['org-1', ['PP-T17', 'PP-T22', 'PP-T29']]);
    // PP-T22's text also allows a flight-time ratio that is not m/s, so the coach is told which one the number is.
    expect(tests[1].entry_note).toContain('jump height divided by ground contact time, in m/s');
    expect(tests[0].entry_note).toBe('');
  });

  test('imported test: results are one athlete\'s own, scoped to the gym, newest first, never a stored empty as 0, and say when older ones exist', async () => {
    mockQuery.mockResolvedValue([SAVED, { ...SAVED, assessment_id: 'a2', result: {} }]);
    const read = await listImportedTestResults('org-1', 'ath-1');
    expect(read.results.map((r) => r.assessment_id)).toEqual(['a1']);
    expect(read.truncated).toBe(false);
    const [sql, params] = mockQuery.mock.calls[0];
    expect(String(sql)).toContain('a.organization_id = $1 and a.athlete_id = $2');
    expect(String(sql)).toContain('ath.deleted_at is null');
    expect(params).toEqual(['org-1', 'ath-1', ['PP-T17', 'PP-T22', 'PP-T29'], 201]);
    mockQuery.mockResolvedValue(Array.from({ length: 201 }, (_, i) => ({ ...SAVED, assessment_id: `a${i}` })));
    expect((await listImportedTestResults('org-1', 'ath-1')).truncated).toBe(true);
  });
});

describe('imported test: the athlete\'s own read (athlete/assessments) never lists these tests', () => {
  test('imported test: that read lists the gym\'s own protocols and the mobility prefix only, and none of the three is either', () => {
    const own = PPBF_ASSESSMENT_PROTOCOLS.map((p) => p.protocol_id);
    for (const id of IMPORTED_TEST_IDS) {
      expect(own).not.toContain(id);
      expect(id.startsWith(MOBILITY_PREFIX)).toBe(false);
    }
  });
});

