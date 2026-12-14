/**
 * recordAdjudication refuses a resolution that contradicts its own missed-event
 * verdict, before anything is written (lane FIX-CAL, FIXCAL-4; OVERWATCH GO
 * 7445501409 on #2456).
 *
 * Accepting a side's reading says that side's event is the one to keep. A
 * verdict that no event was valid, or that the OTHER side's event was the real
 * one, says the opposite. gold.ts already refuses body points on such a record
 * (OVERWATCH 7441235955 on #2390, 7b-1-Q2); this is the same rule at write
 * time, so the adjudicate page cannot store the pair at all.
 *
 * The db module is mocked: every case here is decided before the transaction
 * opens, and the controls prove the transaction IS reached for a pair that
 * agrees. calibrationAdjudication.pg.test.ts runs the same refusal against a
 * real database.
 */
jest.mock('../db', () => ({
  query: jest.fn(),
  queryOne: jest.fn(),
  withTransaction: jest.fn(),
}));

import { withTransaction } from '../db';
import { recordAdjudication, type RecordAdjudicationInput } from './adjudication';

const mockWithTransaction = jest.mocked(withTransaction);

/** Reached only by an input that passed every check; the value is not read. */
const REACHED = { adjudication: { adjudication_id: 'reached' }, fields: [] };

function input(overrides: Partial<RecordAdjudicationInput>): RecordAdjudicationInput {
  return {
    organizationId: 'org-1',
    adjudicationId: 'adj-1',
    calibrationClipId: 'clip-1',
    annotationSetIdA: 'set-a',
    annotationSetIdB: 'set-b',
    sourceEventIdA: null,
    sourceEventIdB: null,
    resolutionType: 'unresolvable',
    missedEventVerdict: null,
    adjudicatorAccountId: 'acct-1',
    ontologyVersion: 'boxing-0.1',
    expectedCurrentRevision: 0,
    ...overrides,
  } as RecordAdjudicationInput;
}

beforeEach(() => {
  mockWithTransaction.mockReset();
  mockWithTransaction.mockResolvedValue(REACHED as never);
});

describe('a resolution that contradicts its missed-event verdict is refused before any write', () => {
  test.each([
    ['accept_a', 'neither_valid', { sourceEventIdA: 'evt-a' }],
    ['accept_a', 'b_event_real', { sourceEventIdA: 'evt-a' }],
    ['accept_b', 'neither_valid', { sourceEventIdB: 'evt-b' }],
    ['accept_b', 'a_event_real', { sourceEventIdB: 'evt-b' }],
  ] as const)('%s with %s', async (resolutionType, missedEventVerdict, events) => {
    await expect(
      recordAdjudication(input({ resolutionType, missedEventVerdict, ...events })),
    ).rejects.toThrow(/^Missing missed_event_verdict: /);
    expect(mockWithTransaction).not.toHaveBeenCalled();
  });

  test('the refusal names both values, so the page can show why', async () => {
    await expect(
      recordAdjudication(input({
        resolutionType: 'accept_a',
        missedEventVerdict: 'b_event_real',
        sourceEventIdA: 'evt-a',
      })),
    ).rejects.toThrow(/accept_a.*b_event_real/);
  });
});

describe('every other pair is unchanged', () => {
  test.each([
    ['accept_a', 'a_event_real', { sourceEventIdA: 'evt-a' }],
    ['accept_a', 'both_distinct', { sourceEventIdA: 'evt-a' }],
    ['accept_a', 'unresolvable', { sourceEventIdA: 'evt-a' }],
    ['accept_a', null, { sourceEventIdA: 'evt-a' }],
    ['accept_b', 'b_event_real', { sourceEventIdB: 'evt-b' }],
    ['accept_b', 'both_distinct', { sourceEventIdB: 'evt-b' }],
    ['accept_b', 'unresolvable', { sourceEventIdB: 'evt-b' }],
    ['accept_b', null, { sourceEventIdB: 'evt-b' }],
    ['unresolvable', 'neither_valid', { sourceEventIdA: 'evt-a' }],
    ['agreement', 'b_event_real', { sourceEventIdA: 'evt-a' }],
  ] as const)('%s with %s reaches the transaction', async (resolutionType, missedEventVerdict, events) => {
    await expect(
      recordAdjudication(input({ resolutionType, missedEventVerdict, ...events })),
    ).resolves.toBe(REACHED);
    expect(mockWithTransaction).toHaveBeenCalledTimes(1);
  });

  test.each([
    ['unresolvable', 'a_event_real'],
    ['unresolvable', 'b_event_real'],
    ['new_adjudicated_value', 'neither_valid'],
    ['new_adjudicated_value', 'a_event_real'],
    ['new_adjudicated_value', 'b_event_real'],
  ] as const)('%s with %s reaches the transaction', async (resolutionType, missedEventVerdict) => {
    await expect(
      recordAdjudication(input({
        resolutionType,
        missedEventVerdict,
        sourceEventIdA: 'evt-a',
        // new_adjudicated_value must carry the value the adjudicator supplied.
        fields: [{
          adjudicatedFieldId: 'fld-1',
          fieldName: 'punch_type',
          disagreementCategory: 'EVENT_MISSED',
          resolvedFrom: 'adjudicator',
          resolvedValue: 'lead_hook',
        }],
      })),
    ).resolves.toBe(REACHED);
    expect(mockWithTransaction).toHaveBeenCalledTimes(1);
  });
});
