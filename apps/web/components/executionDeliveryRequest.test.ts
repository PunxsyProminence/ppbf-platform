// The requests The Work sends to record which drill or workout a piece of work was and on which days, and how it
// reads their answers (slice 10, GO 8248499934). The route and the writer are held in the option suite.

import {
  closeBody,
  daysBeyond,
  correctionDeliveryFields,
  deliveryBody,
  holdsWhatWasSent,
  readSaveAnswer,
  sameOption,
  type DeliveryOption,
  type DeliveryRecord,
} from './executionDeliveryRequest';

const JAB_B: DeliveryOption = { kind: 'drill', lineage_id: 'lin-jab', version: 3, demand_level: 'B' };
const PADS: DeliveryOption = { kind: 'workout', lineage_id: 'lin-pads', version: 2 };
const RECORD: DeliveryRecord = { execution_id: 'e-1', athlete_id: 'ath-1', row_version: 'v-1', option: null, delivered_session_days: null };
const answer = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body }) as unknown as Response;

describe('record_delivery: only what the coach picked', () => {
  test('the option alone, as the read gave it, with the record it was read with', () => {
    expect(deliveryBody(RECORD, JAB_B, [])).toEqual({
      action: 'record_delivery', execution_id: 'e-1', athlete_id: 'ath-1', expected_row_version: 'v-1', option: JAB_B,
    });
  });

  test('a workout sends no level, even one left on it', () => {
    expect(deliveryBody(RECORD, { ...PADS, demand_level: 'A' }, [])!.option).toEqual({ kind: 'workout', lineage_id: 'lin-pads', version: 2 });
  });

  test('added days go after every stored one, repeats kept; no option is sent when none is picked', () => {
    const body = deliveryBody({ ...RECORD, option: JAB_B, delivered_session_days: ['2026-12-02', '2026-12-02'] }, null, ['2026-12-01', '2026-12-31']);
    expect(body).toEqual({
      action: 'record_delivery', execution_id: 'e-1', athlete_id: 'ath-1', expected_row_version: 'v-1',
      delivered_session_days: ['2026-12-02', '2026-12-02', '2026-12-01', '2026-12-31'],
    });
  });

  test('the stored option is not sent again; another one is, for the writer to refuse by name', () => {
    expect(deliveryBody({ ...RECORD, option: JAB_B }, { ...JAB_B }, ['2026-12-31'])).not.toHaveProperty('option');
    expect(deliveryBody({ ...RECORD, option: JAB_B }, { ...JAB_B, demand_level: 'C' }, [])!.option).toEqual({ ...JAB_B, demand_level: 'C' });
    expect(deliveryBody({ ...RECORD, option: JAB_B }, { ...JAB_B, version: 2 }, [])!.option).toEqual({ ...JAB_B, version: 2 });
  });

  test('nothing picked and no day added is nothing to send', () => {
    expect(deliveryBody(RECORD, null, [])).toBeNull();
    expect(deliveryBody({ ...RECORD, option: JAB_B }, JAB_B, [])).toBeNull();
  });
});

describe('a correction sends only the part the coach changed', () => {
  const stored = { ...RECORD, option: JAB_B, delivered_session_days: ['2026-12-02', '2026-12-04'] };

  test('both as recorded, the days in another order too: neither is sent, so both carry over', () => {
    expect(correctionDeliveryFields(stored, { ...JAB_B }, ['2026-12-04', '2026-12-02'])).toEqual({});
  });

  test('another option; "No drill or workout" is null; a removed day sends the new list; no days left is null', () => {
    expect(correctionDeliveryFields(stored, PADS, stored.delivered_session_days)).toEqual({ option: { kind: 'workout', lineage_id: 'lin-pads', version: 2 } });
    expect(correctionDeliveryFields(stored, null, stored.delivered_session_days)).toEqual({ option: null });
    expect(correctionDeliveryFields(stored, JAB_B, ['2026-12-04'])).toEqual({ delivered_session_days: ['2026-12-04'] });
    expect(correctionDeliveryFields(stored, JAB_B, [])).toEqual({ delivered_session_days: null });
  });

  test('on a record with neither, nothing is sent until something is picked', () => {
    expect(correctionDeliveryFields(RECORD, null, [])).toEqual({});
    expect(correctionDeliveryFields(RECORD, JAB_B, ['2026-12-31'])).toEqual({ option: JAB_B, delivered_session_days: ['2026-12-31'] });
  });
});

test('an option is the same only in kind, lineage, version and, for a drill, level', () => {
  expect(sameOption(JAB_B, { ...JAB_B })).toBe(true);
  expect(sameOption(null, undefined)).toBe(true);
  expect(sameOption(JAB_B, null)).toBe(false);
  for (const other of [{ ...JAB_B, kind: 'workout' as const }, { ...JAB_B, lineage_id: 'x' }, { ...JAB_B, version: 4 }, { ...JAB_B, demand_level: 'A' as const }]) {
    expect(sameOption(JAB_B, other)).toBe(false);
  }
});

test('a record read again is called what was sent only when it holds exactly that (GO 8248499934, 4)', () => {
  const body = deliveryBody(RECORD, JAB_B, ['2026-12-31'])!;
  expect(holdsWhatWasSent({ ...RECORD, option: JAB_B, delivered_session_days: ['2026-12-31'] }, body)).toBe(true);
  expect(holdsWhatWasSent({ ...RECORD, option: { ...JAB_B, demand_level: 'C' }, delivered_session_days: ['2026-12-31'] }, body)).toBe(false);
  expect(holdsWhatWasSent({ ...RECORD, option: JAB_B, delivered_session_days: null }, body)).toBe(false);
  expect(holdsWhatWasSent({ ...RECORD, option: JAB_B, delivered_session_days: ['2026-12-31', '2026-12-31'] }, body)).toBe(false);
  expect(holdsWhatWasSent({ ...RECORD, option: null }, deliveryBody(RECORD, JAB_B, [])!)).toBe(false);
});

describe('the days of one list beyond another', () => {
  it('counts each day as many times as it is not matched', () => {
    expect(daysBeyond(['2026-12-30', '2026-12-31', '2026-12-31'], ['2026-12-31'])).toEqual(['2026-12-30', '2026-12-31']);
    expect(daysBeyond(['2026-12-31'], ['2026-12-31', '2026-12-31'])).toEqual([]);
    expect(daysBeyond([], ['2026-12-31'])).toEqual([]);
    expect(daysBeyond(['2026-12-31', '2026-12-30'], ['2026-12-30', '2026-12-31'])).toEqual([]);
  });
});

describe('an answer', () => {
  test('none at all, and every 5xx, cannot say whether it was saved (GO 8248499934, 3)', async () => {
    expect(await readSaveAnswer(null)).toEqual({ kind: 'not_known' });
    for (const status of [500, 502, 503, 504]) {
      expect(await readSaveAnswer(answer(status, { error: 'Not saved.', code: 'X' }))).toEqual({ kind: 'not_known' });
    }
  });

  test('a save, and a save that changed nothing', async () => {
    expect(await readSaveAnswer(answer(200, { item: RECORD }))).toEqual({ kind: 'saved', item: RECORD, unchanged: false });
    expect(await readSaveAnswer(answer(200, { item: RECORD, unchanged: true }))).toEqual({ kind: 'saved', item: RECORD, unchanged: true });
  });

  test('a refusal keeps its code and its words, or says its status', async () => {
    expect(await readSaveAnswer(answer(409, { error: 'This work is recorded as drill lin-jab version 3 at B.', code: 'INTERVENTION_EXECUTION_OPTION_RECORDED' })))
      .toEqual({ kind: 'refused', status: 409, code: 'INTERVENTION_EXECUTION_OPTION_RECORDED', error: 'This work is recorded as drill lin-jab version 3 at B.' });
    const bare = { ok: false, status: 400, json: async () => { throw new Error('not JSON'); } } as unknown as Response;
    expect(await readSaveAnswer(bare)).toEqual({ kind: 'refused', status: 400, code: undefined, error: 'Not saved (400).' });
  });
});

test("the close-out is the form's facts, in the order the page always sent them, and nothing else of the form", () => {
  const facts = {
    outcome: 'completed', adherence: 'delivered_as_planned', trained_context: 'live', deviations: 'd', deviation_reason: 'r',
    stop_change_reason: '', notes: 'n', setting: 'not sent', started: 'not sent', recordedStart: 'not sent',
  };
  const body = closeBody('e-1', 'v-1', facts, { rounds: 5 }, { trained_task_context_key: null });
  expect(JSON.stringify(body)).toBe(JSON.stringify({
    action: 'close', execution_id: 'e-1', expected_row_version: 'v-1', outcome: 'completed', adherence: 'delivered_as_planned',
    trained_context: 'live', deviations: 'd', deviation_reason: 'r', stop_change_reason: '', notes: 'n', actual_exposure: { rounds: 5 },
    trained_task_context_key: null,
  }));
});
