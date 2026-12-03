// The received punch in the store (boxing-ontology-0.5; OD-2026-12-02-005
// item 5, call A; plan PR #2350, step RP-2).
//
// The database is mocked: the first queryOne is the set's context, the second
// the insert. calibrationAnnotations.pg.test.ts records and edits received
// punches against a real database, and calibrationReceivedPunch.pg.test.ts
// holds the database's own rules.

jest.mock('../db', () => ({
  query: jest.fn(),
  queryOne: jest.fn(),
  withTransaction: jest.fn(),
}));

import { queryOne, withTransaction } from '../db';
import { PilotError } from '../errors';
import {
  recordAnnotationEvent,
  updateAnnotationEvent,
  type AnnotationEventRow,
  type RecordAnnotationEventInput,
  type UpdateAnnotationEventInput,
} from './annotations';
import { CONTACT_RESULTS, RECEIVED_CONTACT_RESULTS, RECEIVED_CONTACT_ZONES } from './ontology';

const mockQueryOne = jest.mocked(queryOne);
const mockWithTransaction = jest.mocked(withTransaction);

const V05 = 'boxing-ontology-0.5';
const RECEIVED_FROM_PARAM = 27;

function contextOf(version: string) {
  return {
    annotation_set_id: 'set-1',
    calibration_clip_id: 'clip-1',
    status: 'in_progress',
    ontology_version: version,
    annotator_account_id: 'acct-1',
    clip_start_ms: 0,
    clip_end_ms: 20_000,
  };
}

/** Fighter 2 took Fighter 1's punch on the head. */
function received(overrides: Partial<RecordAnnotationEventInput> = {}): RecordAnnotationEventInput {
  return {
    organizationId: 'org-1',
    eventId: 'evt-received',
    annotationSetId: 'set-1',
    eventClass: 'received_punch',
    actorTrack: 'fighter_2',
    opponentTrack: 'fighter_1',
    startMs: 1_100,
    endMs: 1_500,
    contactMs: 1_200,
    contactResult: 'clean_target_contact',
    contactZone: 'head',
    receivedFromEventId: 'evt-punch',
    visibility: 'clear',
    certainty: 'clear',
    ...overrides,
  } as RecordAnnotationEventInput;
}

/** Records one event on a set of the given version; resolves to the error, or null. */
async function attempt(
  version: string,
  input: RecordAnnotationEventInput,
  insert: () => Promise<unknown> = async () => ({ event_id: input.eventId }),
) {
  mockQueryOne.mockReset();
  mockQueryOne
    .mockResolvedValueOnce(contextOf(version) as never)
    .mockImplementationOnce((() => insert()) as never);
  return recordAnnotationEvent(input).then(() => null, (error: Error) => error);
}

const inserted = () => mockQueryOne.mock.calls.length === 2;
const insertParams = () => mockQueryOne.mock.calls[1]?.[1] as unknown[];

describe('recording a received punch on a 0.5 set', () => {
  test('a linked one is written with its link, result, zone and contact time', async () => {
    expect(await attempt(V05, received())).toBeNull();
    expect(inserted()).toBe(true);
    const sql = mockQueryOne.mock.calls[1][0] as string;
    expect(sql).toContain('received_from_event_id)');
    const params = insertParams();
    expect(params).toHaveLength(28);
    expect(params[6]).toBe('received_punch');
    expect(params[RECEIVED_FROM_PARAM]).toBe('evt-punch');
    expect(params.slice(13, 21)).toEqual([null, null, null, null, null, 'clean_target_contact', 'head', null]);
  });

  test('an unlinked one is written: the puncher may be out of frame', async () => {
    expect(await attempt(V05, received({ receivedFromEventId: null }))).toBeNull();
    expect(insertParams()[RECEIVED_FROM_PARAM]).toBeNull();
  });

  test.each([...RECEIVED_CONTACT_RESULTS])('result %s is a contact', async (contactResult) => {
    expect(await attempt(V05, received({ contactResult }))).toBeNull();
  });

  test.each(CONTACT_RESULTS.filter((result) => !RECEIVED_CONTACT_RESULTS.includes(result)))(
    'result %s is refused by name: a miss stays on the punch',
    async (contactResult) => {
      const refusal = await attempt(V05, received({ contactResult }));
      expect(refusal?.message).toMatch(/^Missing contact_result: a received punch made contact/);
      expect(inserted()).toBe(false);
    },
  );

  test.each([...RECEIVED_CONTACT_ZONES])('zone %s is where it landed', async (contactZone) => {
    expect(await attempt(V05, received({ contactZone }))).toBeNull();
  });

  test.each([
    ['zone none', { contactZone: 'none' }, /^Missing contact_zone/],
    ['no zone', { contactZone: null }, /^Missing contact_zone/],
    ['no result', { contactResult: null }, /^Missing contact_result/],
    ['no contact time', { contactMs: null }, /^Missing contact_ms: a received punch carries the time it landed$/],
    ['a stance on the event', { stance: 'orthodox' }, /^Missing stance/],
    ['a peak time', { peakMs: 1_300 }, /^Missing peak_ms/],
  ] as const)('%s is refused by name before anything is written', async (_label, overrides, message) => {
    const refusal = await attempt(V05, received(overrides as Partial<RecordAnnotationEventInput>));
    expect(refusal?.message).toMatch(message);
    expect(inserted()).toBe(false);
  });

  test.each([
    ['physical_hand', { physicalHand: 'left' }],
    ['hand_role', { handRole: 'lead' }],
    ['punch_type', { punchType: 'lead_straight' }],
    ['target_zone', { targetZone: 'head' }],
    ['defense_type', { defenseType: 'block' }],
    ['combination_group', { combinationGroup: 'combo-1' }],
    ['sequence_order', { sequenceOrder: 1 }],
    ['counter_against_event_id', { counterAgainstEventId: 'evt-other' }],
    ['defends_against_event_id', { defendsAgainstEventId: 'evt-other' }],
  ] as const)('%s is refused: a received punch cannot carry it', async (field, overrides) => {
    const refusal = await attempt(V05, received(overrides as Partial<RecordAnnotationEventInput>));
    expect(refusal?.message).toBe(`Missing ${field}: a received punch cannot carry it`);
    expect(inserted()).toBe(false);
  });

  test.each([false, 0, '   '])('a link that is not an id (%p) is refused, never stored as no link', async (value) => {
    const refusal = await attempt(V05, received({ receivedFromEventId: value as never }));
    expect(refusal?.message).toMatch(/^Missing received_from_event_id/);
    expect(inserted()).toBe(false);
  });

  test('a link to itself is refused before anything is written, spaces and all', async () => {
    expect((await attempt(V05, received({ eventId: ' evt-received ', receivedFromEventId: 'evt-received' })))?.message)
      .toBe('Missing received_from_event_id: an event cannot point at itself');
    const refusal = await attempt(V05, received({ receivedFromEventId: 'evt-received' }));
    expect(refusal?.message).toBe('Missing received_from_event_id: an event cannot point at itself');
    expect(inserted()).toBe(false);
  });
});

describe.each(['boxing-ontology-0.1', 'boxing-ontology-0.2', 'boxing-ontology-0.3', 'boxing-ontology-0.4'])(
  'on a %s set',
  (version) => {
    test('a received punch is refused by name: old studies finish on old labels', async () => {
      const input = version === 'boxing-ontology-0.1'
        ? received({ actorTrack: 'blue', opponentTrack: 'red' })
        : received();
      const refusal = await attempt(version, input);
      expect(refusal?.message).toBe(
        `Missing event_class: a received punch is labelled only in a ${V05} set; this set is ${version}`,
      );
      expect(inserted()).toBe(false);
    });
  },
);

describe('the other classes', () => {
  test.each([
    ['a punch', {
      eventClass: 'punch', actorTrack: 'fighter_1', opponentTrack: 'fighter_2', physicalHand: 'left', handRole: 'lead',
      punchType: 'lead_straight', targetZone: 'head', contactZone: null,
    }, 'Missing received_from_event_id: only a received punch names the punch it took'],
    ['a defence', {
      eventClass: 'defense', defenseType: 'block', contactResult: null, contactZone: null, contactMs: null,
    }, 'Missing received_from_event_id: a defense cannot carry it'],
  ] as const)('%s cannot carry a link', async (_label, overrides, message) => {
    const refusal = await attempt(V05, received(overrides as Partial<RecordAnnotationEventInput>));
    expect(refusal?.message).toBe(message);
    expect(inserted()).toBe(false);
  });

  test('a punch on a 0.5 set is written with no link', async () => {
    const punch = received({
      eventClass: 'punch', actorTrack: 'fighter_1', opponentTrack: 'fighter_2', physicalHand: 'left',
      handRole: 'lead', punchType: 'lead_straight', targetZone: 'head', contactZone: null, receivedFromEventId: null,
    });
    expect(await attempt(V05, punch)).toBeNull();
    expect(insertParams()[RECEIVED_FROM_PARAM]).toBeNull();
  });

  test('an unknown class is still refused by name', async () => {
    const refusal = await attempt(V05, received({ eventClass: 'received' as never }));
    expect(refusal?.message).toBe('Missing event_class: not a value in the event vocabulary');
  });
});

describe("the database's refusals reach the caller naming the field", () => {
  const refusedWith = (fields: Record<string, unknown>) => async () => {
    throw Object.assign(new Error(String(fields.message ?? 'refused')), fields);
  };

  test.each([
    ['CALIBRATION_RECEIVED_FROM_NOT_IN_THIS_SET', 'Missing received_from_event_id: no such event in this annotation set'],
    ['CALIBRATION_RECEIVED_FROM_NOT_A_CONTACT_PUNCH', 'Missing received_from_event_id: it must name a punch that made contact'],
    ['CALIBRATION_RECEIVED_FROM_SAME_FIGHTER', "Missing received_from_event_id: it must name the other fighter's punch"],
    ['CALIBRATION_RECEIVED_PUNCH_NOT_IN_THIS_VERSION', `Missing event_class: a received punch is labelled only in a ${V05} set`],
  ])('%s', async (code, message) => {
    const refusal = await attempt(V05, received(), refusedWith({ message: code }));
    expect(refusal?.message).toBe(message);
  });

  test('a second received punch for one punch is a 409', async () => {
    const refusal = await attempt(V05, received(), refusedWith({
      code: '23505', constraint: 'idx_calibration_events_one_received_per_punch',
    }));
    expect(refusal).toBeInstanceOf(PilotError);
    expect((refusal as PilotError).status).toBe(409);
    expect((refusal as PilotError).code).toBe('CALIBRATION_PUNCH_ALREADY_RECEIVED');
  });

  test("the link key's refusal names the field", async () => {
    const refusal = await attempt(V05, received(), refusedWith({
      code: '23503', constraint: 'pilot_calibration_events_received_from_fk',
    }));
    expect(refusal?.message).toBe('Missing received_from_event_id: no such event in this annotation set');
  });

  test('anything else comes through as it was', async () => {
    const refusal = await attempt(V05, received(), refusedWith({ message: 'connection reset', code: '08006' }));
    expect(refusal?.message).toBe('connection reset');
    expect(refusal).not.toBeInstanceOf(PilotError);
  });
});

/* The edit path. The stored row is read inside the transaction; the first two
 * client queries are that row and the set's status, the third the update. */
describe('editing in place', () => {
  const STORED_RECEIVED: AnnotationEventRow = {
    organization_id: 'org-1', event_id: 'evt-received', annotation_set_id: 'set-1', calibration_clip_id: 'clip-1',
    clip_start_ms: 0, clip_end_ms: 20_000, event_class: 'received_punch', actor_track: 'fighter_2',
    opponent_track: 'fighter_1', start_ms: 1_100, end_ms: 1_500, contact_ms: 1_200, peak_ms: null,
    physical_hand: null, hand_role: null, stance: null, punch_type: null, target_zone: null,
    contact_result: 'clean_target_contact', contact_zone: 'head', defense_type: null, visibility: 'clear',
    certainty: 'clear', combination_group: null, sequence_order: null, counter_against_event_id: null,
    defends_against_event_id: null, received_from_event_id: 'evt-punch', created_at: '2026-12-02T00:00:00Z',
  };
  const STORED_PUNCH: AnnotationEventRow = {
    ...STORED_RECEIVED, event_id: 'evt-punch', event_class: 'punch', actor_track: 'fighter_1',
    opponent_track: 'fighter_2', physical_hand: 'left', hand_role: 'lead', punch_type: 'lead_straight',
    target_zone: 'head', contact_zone: null, received_from_event_id: null,
  };
  let updateParams: unknown[] | null = null;

  async function editAttempt(
    version: string,
    stored: AnnotationEventRow,
    changes: Partial<UpdateAnnotationEventInput>,
    update: () => unknown = () => ({ rows: [stored], rowCount: 1 }),
  ) {
    mockQueryOne.mockReset();
    mockQueryOne.mockResolvedValueOnce(contextOf(version) as never);
    updateParams = null;
    let calls = 0;
    const client = {
      query: jest.fn(async (_sql: string, params: unknown[]) => {
        calls += 1;
        if (calls === 1) return { rows: [stored] };
        if (calls === 2) return { rows: [{ status: 'in_progress' }] };
        updateParams = params;
        return update();
      }),
    };
    mockWithTransaction.mockImplementation((async (work: (c: typeof client) => unknown) => work(client)) as never);
    return updateAnnotationEvent({
      organizationId: 'org-1', annotationSetId: 'set-1', eventId: stored.event_id, ...changes,
    }).then(() => null, (error: Error) => error);
  }

  test('a received punch can be linked, relinked and unlinked; the link is written', async () => {
    expect(await editAttempt(V05, STORED_RECEIVED, { receivedFromEventId: 'evt-punch-2' })).toBeNull();
    expect(updateParams?.[24]).toBe('evt-punch-2');
    expect(await editAttempt(V05, STORED_RECEIVED, { receivedFromEventId: null })).toBeNull();
    expect(updateParams?.[24]).toBeNull();
  });

  test('a stored link is written back unchanged when the edit does not send one', async () => {
    expect(await editAttempt(V05, STORED_RECEIVED, { contactZone: 'torso' })).toBeNull();
    expect(updateParams?.[24]).toBe('evt-punch');
    expect(updateParams?.[16]).toBe('torso');
  });

  test('its result may change between contact results, never to a miss', async () => {
    expect(await editAttempt(V05, STORED_RECEIVED, { contactResult: 'guard_contact' })).toBeNull();
    const refusal = await editAttempt(V05, STORED_RECEIVED, { contactResult: 'no_contact' });
    expect(refusal?.message).toMatch(/^Missing contact_result/);
    expect(updateParams).toBeNull();
  });

  test('a link to itself is refused before the update', async () => {
    const refusal = await editAttempt(V05, STORED_RECEIVED, { receivedFromEventId: 'evt-received' });
    expect(refusal?.message).toBe('Missing received_from_event_id: an event cannot point at itself');
    expect(updateParams).toBeNull();
  });

  test('a punch cannot be given a link', async () => {
    const refusal = await editAttempt(V05, STORED_PUNCH, { receivedFromEventId: 'evt-other' });
    expect(refusal?.message).toBe('Missing received_from_event_id: only a received punch names the punch it took');
    expect(updateParams).toBeNull();
  });

  test('a 0.4 punch cannot be turned into a received punch', async () => {
    const refusal = await editAttempt('boxing-ontology-0.4', STORED_PUNCH, {
      eventClass: 'received_punch', actorTrack: 'fighter_2', physicalHand: null, handRole: null,
      punchType: null, targetZone: null, contactZone: 'head',
    });
    expect(refusal?.message).toMatch(/^Missing event_class: a received punch is labelled only in a boxing-ontology-0\.5 set/);
    expect(updateParams).toBeNull();
  });

  test('a linked punch the database holds is a 409 that says what to do', async () => {
    const refusal = await editAttempt(V05, STORED_PUNCH, { contactResult: 'no_contact', contactMs: null }, () => {
      throw Object.assign(new Error('CALIBRATION_PUNCH_HAS_RECEIVED_EVENT'), { code: '23514' });
    });
    expect(refusal).toBeInstanceOf(PilotError);
    expect((refusal as PilotError).status).toBe(409);
    expect((refusal as PilotError).code).toBe('CALIBRATION_PUNCH_HAS_RECEIVED_EVENT');
    expect(refusal?.message).toMatch(/^Conflict: a received punch is linked to this punch/);
  });

  test('a link the database cannot find is the 400 naming the link, not a marks 409, when the span moved too', async () => {
    const refusal = await editAttempt(V05, STORED_RECEIVED, { startMs: 1_050, receivedFromEventId: 'evt-typo' }, () => {
      throw Object.assign(new Error('CALIBRATION_RECEIVED_FROM_NOT_IN_THIS_SET'), { code: '23503' });
    });
    expect(refusal).not.toBeInstanceOf(PilotError);
    expect(refusal?.message).toBe('Missing received_from_event_id: no such event in this annotation set');
  });

  test("an actor moved onto the linked punch's fighter names actor_track", async () => {
    const refusal = await editAttempt(V05, STORED_RECEIVED, { actorTrack: 'fighter_1', opponentTrack: 'fighter_2' }, () => {
      throw Object.assign(new Error('CALIBRATION_RECEIVED_FROM_SAME_FIGHTER'), { code: '23514' });
    });
    expect(refusal?.message).toMatch(/^Missing actor_track: a received punch's actor is the fighter hit/);
  });

  test.each([
    ['CALIBRATION_RECEIVED_FROM_SAME_FIGHTER', {}, /^Missing received_from_event_id: it must name the other fighter's punch$/],
    ['a second link to one punch', { code: '23505', constraint: 'idx_calibration_events_one_received_per_punch' },
      /^Conflict: that punch already has a received punch linked to it$/],
  ] as const)('%s on an edit reaches the caller translated', async (message, fields, expected) => {
    const refusal = await editAttempt(V05, STORED_RECEIVED, { receivedFromEventId: 'evt-punch-2' }, () => {
      throw Object.assign(new Error(message), fields);
    });
    expect(refusal?.message).toMatch(expected);
  });
});

/* What a counter or a defense may name (plan #2350, RP-6). The client routes
 * each statement by its text: the stored row, the set's status, the class of
 * the event a link names, whether a link names the edited event, and the
 * write. calibrationAnnotations.pg.test.ts holds the same rules, and the
 * locking, against a real database. */
describe('what a counter or a defense may name (RP-6)', () => {
  const COUNTER_REFUSED = 'Missing counter_against_event_id: a counter answers a punch or a defense, never a received punch';
  const DEFENDS_REFUSED = 'Missing defends_against_event_id: a defense defends against a punch';
  const CLASSES: Record<string, string> = {
    'evt-punch': 'punch', 'evt-block': 'defense', 'evt-received': 'received_punch',
  };
  const punch = (overrides: Partial<RecordAnnotationEventInput> = {}) => received({
    eventId: 'evt-new', eventClass: 'punch', actorTrack: 'fighter_1', opponentTrack: 'fighter_2', physicalHand: 'left',
    handRole: 'lead', punchType: 'lead_straight', targetZone: 'head', contactZone: null, receivedFromEventId: null,
    ...overrides,
  });
  const defense = (overrides: Partial<RecordAnnotationEventInput> = {}) => received({
    eventId: 'evt-new', eventClass: 'defense', defenseType: 'block', contactResult: null, contactZone: null,
    contactMs: null, receivedFromEventId: null, ...overrides,
  });

  let statements: Array<[string, unknown[]]> = [];
  function clientFor(stored: AnnotationEventRow | null, linksToIt = { by_counter: false, by_defense: false }) {
    statements = [];
    return {
      query: jest.fn(async (sql: string, params: unknown[]) => {
        statements.push([sql, params]);
        if (sql.includes('for no key update')) return { rows: stored ? [stored] : [] };
        if (sql.includes('calibration_annotation_sets')) return { rows: [{ status: 'in_progress' }] };
        if (sql.includes('select event_class')) {
          const eventClass = CLASSES[params[2] as string];
          return { rows: eventClass ? [{ event_class: eventClass }] : [] };
        }
        if (sql.includes('as by_counter')) return { rows: [linksToIt] };
        return { rows: [stored ?? { event_id: 'evt-new' }], rowCount: 1 };
      }),
    };
  }
  const reads = () => statements.filter(([sql]) => sql.includes('select event_class'));
  const wrote = () => statements.some(([sql]) => /^\s*(insert|update)/.test(sql));

  async function recordLinked(version: string, input: RecordAnnotationEventInput) {
    mockQueryOne.mockReset();
    mockQueryOne.mockResolvedValueOnce(contextOf(version) as never);
    mockWithTransaction.mockReset();
    const client = clientFor(null);
    mockWithTransaction.mockImplementation((async (work: (c: typeof client) => unknown) => work(client)) as never);
    return recordAnnotationEvent(input).then(() => null, (error: Error) => error);
  }

  describe('recording', () => {
    test.each([
      ['a punch', 'evt-punch'],
      ['a defense', 'evt-block'],
    ])('a counter may answer %s; the event named is read FOR SHARE before the insert, in its transaction', async (_label, target) => {
      expect(await recordLinked(V05, punch({ counterAgainstEventId: target }))).toBeNull();
      expect(reads()).toHaveLength(1);
      const [sql, params] = reads()[0];
      expect(sql).toMatch(/for share/);
      expect(params).toEqual(['org-1', 'set-1', target]);
      expect(wrote()).toBe(true);
      expect(statements.findIndex(([s]) => s.includes('insert'))).toBeGreaterThan(statements.indexOf(reads()[0]));
      expect(mockQueryOne).toHaveBeenCalledTimes(1);
    });

    test('a counter to a received punch is refused by name, and nothing is written', async () => {
      expect((await recordLinked(V05, punch({ counterAgainstEventId: 'evt-received' })))?.message).toBe(COUNTER_REFUSED);
      expect(wrote()).toBe(false);
    });

    test('a defense may defend against a punch', async () => {
      expect(await recordLinked(V05, defense({ defendsAgainstEventId: 'evt-punch' }))).toBeNull();
      expect(wrote()).toBe(true);
    });

    test.each(['evt-block', 'evt-received'])('a defense against %s is refused by name, and nothing is written', async (target) => {
      expect((await recordLinked(V05, defense({ defendsAgainstEventId: target })))?.message).toBe(DEFENDS_REFUSED);
      expect(wrote()).toBe(false);
    });

    test('the defends rule holds on a 0.4 set too', async () => {
      expect((await recordLinked('boxing-ontology-0.4', defense({ defendsAgainstEventId: 'evt-block' })))?.message)
        .toBe(DEFENDS_REFUSED);
    });

    test.each([
      ['counter_against_event_id', punch({ counterAgainstEventId: 'evt-gone' })],
      ['defends_against_event_id', defense({ defendsAgainstEventId: 'evt-gone' })],
    ])('%s naming no event of this set is refused by name', async (field, input) => {
      expect((await recordLinked(V05, input))?.message).toBe(`Missing ${field}: no such event in this annotation set`);
      expect(wrote()).toBe(false);
    });

    test.each([
      ['counter_against_event_id', punch({ counterAgainstEventId: 'evt-new' })],
      ['defends_against_event_id', defense({ defendsAgainstEventId: 'evt-new' })],
    ])('%s naming the event itself is refused by name before anything is read', async (field, input) => {
      expect((await recordLinked(V05, input))?.message).toBe(`Missing ${field}: an event cannot point at itself`);
      expect(statements).toHaveLength(0);
    });

    test('with no counter or defends link nothing is read, and the insert runs alone', async () => {
      mockWithTransaction.mockReset();
      expect(await attempt(V05, punch())).toBeNull();
      expect(inserted()).toBe(true);
      expect(mockWithTransaction).not.toHaveBeenCalled();
    });
  });

  describe('editing in place', () => {
    const STORED_PUNCH: AnnotationEventRow = {
      organization_id: 'org-1', event_id: 'evt-edited', annotation_set_id: 'set-1', calibration_clip_id: 'clip-1',
      clip_start_ms: 0, clip_end_ms: 20_000, event_class: 'punch', actor_track: 'fighter_1', opponent_track: 'fighter_2',
      start_ms: 1_100, end_ms: 1_500, contact_ms: 1_200, peak_ms: null, physical_hand: 'left', hand_role: 'lead',
      stance: null, punch_type: 'lead_straight', target_zone: 'head', contact_result: 'clean_target_contact',
      contact_zone: null, defense_type: null, visibility: 'clear', certainty: 'clear', combination_group: null,
      sequence_order: null, counter_against_event_id: null, defends_against_event_id: null,
      received_from_event_id: null, created_at: '2026-12-02T00:00:00Z',
    };
    const STORED_DEFENSE: AnnotationEventRow = {
      ...STORED_PUNCH, event_class: 'defense', actor_track: 'fighter_2', opponent_track: 'fighter_1',
      contact_ms: null, physical_hand: null, hand_role: null, punch_type: null, target_zone: null,
      contact_result: null, defense_type: 'block',
    };
    const TO_RECEIVED = {
      eventClass: 'received_punch', physicalHand: null, handRole: null, punchType: null, targetZone: null,
      contactZone: 'head',
    } as Partial<UpdateAnnotationEventInput>;
    const TO_DEFENSE = {
      eventClass: 'defense', defenseType: 'block', punchType: null, targetZone: null, contactResult: null,
      contactZone: null, contactMs: null,
    } as Partial<UpdateAnnotationEventInput>;

    async function edit(
      stored: AnnotationEventRow,
      changes: Partial<UpdateAnnotationEventInput>,
      linksToIt = { by_counter: false, by_defense: false },
    ) {
      mockQueryOne.mockReset();
      mockQueryOne.mockResolvedValueOnce(contextOf(V05) as never);
      const client = clientFor(stored, linksToIt);
      mockWithTransaction.mockImplementation((async (work: (c: typeof client) => unknown) => work(client)) as never);
      return updateAnnotationEvent({
        organizationId: 'org-1', annotationSetId: 'set-1', eventId: stored.event_id, ...changes,
      }).then(() => null, (error: Error) => error);
    }
    const askedLinksToIt = () => statements.some(([sql]) => sql.includes('as by_counter'));

    test('a counter to a received punch, or a defense against a non-punch, is refused before the update', async () => {
      expect((await edit(STORED_PUNCH, { counterAgainstEventId: 'evt-received' }))?.message).toBe(COUNTER_REFUSED);
      expect(wrote()).toBe(false);
      expect((await edit(STORED_DEFENSE, { defendsAgainstEventId: 'evt-block' }))?.message).toBe(DEFENDS_REFUSED);
      expect(wrote()).toBe(false);
    });

    test('a link left as stored is not re-checked, sent again or not: an old row stays editable', async () => {
      // Only a direct call could have stored this one (a defense against a defense).
      const old = { ...STORED_DEFENSE, defends_against_event_id: 'evt-block' };
      expect(await edit(old, { certainty: 'probable' })).toBeNull();
      expect(reads()).toHaveLength(0);
      expect(wrote()).toBe(true);
      expect(await edit(old, { certainty: 'probable', defendsAgainstEventId: 'evt-block' })).toBeNull();
      expect(reads()).toHaveLength(0);
      expect(wrote()).toBe(true);
    });

    test('changing a stored link checks the new one', async () => {
      const old = { ...STORED_DEFENSE, defends_against_event_id: 'evt-block' };
      expect((await edit(old, { defendsAgainstEventId: 'evt-received' }))?.message).toBe(DEFENDS_REFUSED);
      expect(wrote()).toBe(false);
      expect(await edit(old, { defendsAgainstEventId: 'evt-punch' })).toBeNull();
      expect(reads()).toHaveLength(1);
      expect(wrote()).toBe(true);
    });

    test('allowed links are written', async () => {
      expect(await edit(STORED_PUNCH, { counterAgainstEventId: 'evt-block' })).toBeNull();
      expect(wrote()).toBe(true);
      expect(await edit(STORED_DEFENSE, { defendsAgainstEventId: 'evt-punch' })).toBeNull();
      expect(wrote()).toBe(true);
    });

    test('a punch a counter answers cannot become a received punch, but may become a defense', async () => {
      const counted = { by_counter: true, by_defense: false };
      expect((await edit(STORED_PUNCH, TO_RECEIVED, counted))?.message)
        .toMatch(/^Missing event_class: a counter in this set answers this event, so it cannot become a received punch/);
      expect(wrote()).toBe(false);
      expect(await edit(STORED_PUNCH, TO_DEFENSE, counted)).toBeNull();
      expect(wrote()).toBe(true);
    });

    test.each([['a defense', TO_DEFENSE], ['a received punch', TO_RECEIVED]])(
      'a punch a defense defends against cannot become %s',
      async (label, changes) => {
        expect((await edit(STORED_PUNCH, changes, { by_counter: false, by_defense: true }))?.message).toBe(
          `Missing event_class: a defense in this set defends against this event, so it cannot become ${label}. `
          + 'Clear what that defense defends against first.',
        );
        expect(wrote()).toBe(false);
      },
    );

    test('a class change with no link naming the event is written; the question is asked only when the class changes', async () => {
      expect(await edit(STORED_PUNCH, TO_RECEIVED)).toBeNull();
      expect(askedLinksToIt()).toBe(true);
      expect(wrote()).toBe(true);
      expect(await edit(STORED_PUNCH, { certainty: 'probable' })).toBeNull();
      expect(askedLinksToIt()).toBe(false);
    });
  });
});
