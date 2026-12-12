// 25D-F7: an empty stored value is read as "not recorded" (NaN, which the readers leave
// out), never as 0; a real stored 0 stays 0. No database: query is stubbed.
jest.mock('./db', () => ({ query: jest.fn(), queryOne: jest.fn() }));

import { query } from './db';
import { listAthleteAssessmentHistory, readStoredNumber } from './assessmentResults';
import { listMobilityReadings } from './mobilityTests';

const mockQuery = query as jest.Mock;
const base = { administered_on: '2026-12-01', assessor_role: 'coach', conditions_note: '', created_at: '2026-12-01T10:00:00Z' };

describe('readStoredNumber', () => {
  it.each([[null], [undefined], [''], ['  '], [{}], [true]])('%p is not recorded', (raw) => {
    expect(Number.isNaN(readStoredNumber(raw))).toBe(true);
  });
  it.each([[0, 0], ['0', 0], [41.5, 41.5], ['2.4', 2.4]])('%p reads as %p', (raw, out) => {
    expect(readStoredNumber(raw)).toBe(out);
  });
});

describe('history entries from empty stored values', () => {
  it('leaves out an empty jump or rating value and keeps a real 0', async () => {
    mockQuery.mockResolvedValueOnce([
      { ...base, assessment_id: 'a1', protocol_id: 'ppbf-jump-cmj-height', assessment_type: 'x', result: { value: null } },
      { ...base, assessment_id: 'a2', protocol_id: 'ppbf-skill-rating-jab', assessment_type: 'x', result: { level: '' } },
      { ...base, assessment_id: 'a3', protocol_id: 'ppbf-jump-cmj-height', assessment_type: 'x', result: { value: 0 } },
    ]);
    const { entries } = await listAthleteAssessmentHistory('org', 'ath');
    expect(entries.map((e) => e.assessment_id)).toEqual(['a3']);
    expect(entries[0].value).toBe(0);
  });
  it('keeps a shuttle with a level but no shuttle number, and leaves out one with no level', async () => {
    mockQuery.mockResolvedValueOnce([
      { ...base, assessment_id: 's1', protocol_id: 'ppbf-shuttle-20m', assessment_type: 'x', result: { level: 7, shuttle: '' } },
      { ...base, assessment_id: 's2', protocol_id: 'ppbf-shuttle-20m', assessment_type: 'x', result: { level: '', shuttle: 3 } },
    ]);
    const { entries } = await listAthleteAssessmentHistory('org', 'ath');
    expect(entries.map((e) => e.assessment_id)).toEqual(['s1']);
    expect(Number.isNaN(entries[0].shuttle)).toBe(true);
  });
  it('leaves out an empty mobility value', async () => {
    mockQuery.mockResolvedValueOnce([
      { ...base, assessment_id: 'm1', protocol_id: 'p', result: { value: '' }, test_name: 't', test_active: true },
      { ...base, assessment_id: 'm2', protocol_id: 'p', result: { value: 0 }, test_name: 't', test_active: true },
    ]);
    const { readings } = await listMobilityReadings('org', 'ath');
    expect(readings.map((r) => r.assessment_id)).toEqual(['m2']);
    expect(readings[0].value).toBe(0);
  });
});
