// The requests The Work sends to record which drill or workout a piece of work was and on which days, and how it
// reads their answers (slice 10, GO 8248499934). The route and the writer are held in the option suite.

import {
  CLOSES_ON,
  closeBody,
  correctionDeliveryFields,
  deliveryBody,
  nothingToSend,
  notKnownWords,
  notSavedWords,
  readSaveAnswer,
  refusalOf,
  sameOption,
  UNFINISHED_PICK,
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

  test('a day swapped for another, as many as before, is a change and is sent (Overwatch 8275857099)', () => {
    expect(correctionDeliveryFields(stored, JAB_B, ['2026-12-02', '2026-12-05'])).toEqual({ delivered_session_days: ['2026-12-02', '2026-12-05'] });
    expect(correctionDeliveryFields(stored, JAB_B, ['2026-12-02', '2026-12-02'])).toEqual({ delivered_session_days: ['2026-12-02', '2026-12-02'] });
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

describe('the words a save leaves, one set for every screen (moved from The Work, Overwatch 8281217451)', () => {
  const SENT = 'Drill: Jab ladder, version 4, level B; Sessions: Dec 31, 2026 (1)';

  test('no answer or a 5xx: fixed words quoting what was sent, for Record and for a correction', () => {
    expect(notKnownWords(SENT)).toBe(`Not known whether this was saved. You sent: ${SENT}. Check what the record holds before you add anything.`);
    expect(notKnownWords('the reason "wrong one"', true))
      .toBe('Not known whether this correction was saved. You sent: the reason "wrong one". Check what the record holds before you send it again.');
  });

  test("Record's three 409s close its form; the record changed is said as such, another in the writer's words without its period", () => {
    expect(CLOSES_ON).toEqual(['INTERVENTION_RECORD_CHANGED', 'INTERVENTION_EXECUTION_CLOSED', 'INTERVENTION_EXECUTION_OPTION_RECORDED']);
    expect(refusalOf({ code: 'INTERVENTION_RECORD_CHANGED', error: 'This record changed since it was loaded. Reload to see it as it stands now.' }))
      .toBe('this record changed after you opened it');
    expect(refusalOf({ code: 'INTERVENTION_EXECUTION_CLOSED', error: 'This work is already closed.' })).toBe('This work is already closed');
    expect(notSavedWords('this record changed after you opened it', SENT))
      .toBe(`Not saved: this record changed after you opened it. You sent: ${SENT}. Check what it holds now before you add anything.`);
  });

  test('a form holding nothing to send, and a drill picked without its level', () => {
    expect(nothingToSend({ option: JAB_B })).toBe('Add a day first.');
    expect(nothingToSend({ option: JAB_B, adherence: 'not_delivered' })).toBe('Add a day first.');
    expect(nothingToSend({ option: null, adherence: 'not_delivered' })).toBe('Pick a drill or workout first.');
    expect(nothingToSend({ option: null, adherence: 'delivered_as_planned' })).toBe('Pick a drill or workout, or add a day, first.');
    expect(UNFINISHED_PICK).toBe('Finish the pick first (a drill needs the level it was done at), or press Pick another.');
  });
});
