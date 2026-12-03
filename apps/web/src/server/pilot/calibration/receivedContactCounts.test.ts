// Guards on the received-punch tally (plan PR #2350, "How counts read").

import { CONTACT_ZONES, RECEIVED_CONTACT_RESULTS, RECEIVED_CONTACT_ZONES } from './ontology';
import { tallyReceivedContacts, type ReceivedContactEvent } from './receivedContactCounts';

function hit(overrides: Partial<ReceivedContactEvent> = {}): ReceivedContactEvent {
  return {
    event_class: 'received_punch',
    actor_track: 'fighter_2',
    contact_result: 'clean_target_contact',
    contact_zone: 'head',
    ...overrides,
  };
}

function tallyOf(events: ReceivedContactEvent[], receiver = 'fighter_2') {
  const tally = tallyReceivedContacts(events).find((row) => row.receiver === receiver);
  if (!tally) throw new Error(`no tally for ${receiver}`);
  return tally;
}

describe('the received-punch tally', () => {
  test('both fighters are shown, Fighter 1 first, even with nothing taken', () => {
    const tallies = tallyReceivedContacts([]);
    expect(tallies.map((row) => [row.receiver, row.total])).toEqual([
      ['fighter_1', 0],
      ['fighter_2', 0],
    ]);
  });

  test('every head contact is counted: clean, glancing, blocked into the head, and non-target', () => {
    const tally = tallyOf(RECEIVED_CONTACT_RESULTS.map((result) => hit({ contact_result: result })));

    expect(tally.head).toBe(4);
    expect(tally.total).toBe(4);
    // Only the clean one is a clean target hit.
    expect(tally.clean).toEqual({ head: 1, torso: 0, elsewhere: 0 });
  });

  test('clean target hits are counted apart, by where they landed', () => {
    const tally = tallyOf([
      hit({ contact_zone: 'head' }),
      hit({ contact_zone: 'torso' }),
      hit({ contact_zone: 'torso' }),
      hit({ contact_zone: 'unknown' }),
      hit({ contact_zone: 'torso', contact_result: 'glancing_target_contact' }),
    ]);

    expect(tally.clean).toEqual({ head: 1, torso: 2, elsewhere: 1 });
    expect(tally.torso).toBe(3);
  });

  test('guard and arm contacts, non-target contacts and place-not-seen are each shown, never dropped', () => {
    const tally = tallyOf([
      hit({ contact_zone: 'glove', contact_result: 'guard_contact' }),
      hit({ contact_zone: 'forearm', contact_result: 'guard_contact' }),
      hit({ contact_zone: 'arm', contact_result: 'glancing_target_contact' }),
      hit({ contact_zone: 'non_target', contact_result: 'non_target_contact' }),
      hit({ contact_zone: 'unknown', contact_result: 'glancing_target_contact' }),
    ]);

    expect(tally).toMatchObject({ total: 5, head: 0, torso: 0, guardOrArms: 3, nonTarget: 1, placeNotSeen: 1 });
  });

  test('a hit whose place was not seen is never counted as head', () => {
    const tally = tallyOf([hit({ contact_zone: 'unknown' })]);
    expect(tally.head).toBe(0);
    expect(tally.placeNotSeen).toBe(1);
  });

  test('every received zone has a bucket, and the buckets add up to the total', () => {
    const events = RECEIVED_CONTACT_ZONES.map((zone) => hit({ contact_zone: zone }));
    // A stored value this build does not know is shown, not dropped.
    events.push(hit({ contact_zone: 'back_of_head' }));
    const tally = tallyOf(events);

    expect(tally.unreadable).toBe(1);
    expect(tally.head + tally.torso + tally.guardOrArms + tally.nonTarget + tally.placeNotSeen + tally.unreadable)
      .toBe(tally.total);
    expect(tally.total).toBe(RECEIVED_CONTACT_ZONES.length + 1);
  });

  test('the received zones are every contact zone but none', () => {
    expect(RECEIVED_CONTACT_ZONES).toEqual(CONTACT_ZONES.filter((zone) => zone !== 'none'));
  });

  test('each hit counts for the fighter who took it, and punches and defences are not read', () => {
    const tallies = tallyReceivedContacts([
      hit({ actor_track: 'fighter_1' }),
      hit({ actor_track: 'fighter_2' }),
      hit({ actor_track: 'fighter_2', contact_zone: 'torso' }),
      { event_class: 'punch', actor_track: 'fighter_1', contact_result: 'clean_target_contact', contact_zone: 'head' },
      { event_class: 'defense', actor_track: 'fighter_2', contact_result: null, contact_zone: null },
    ]);

    expect(tallies.map((row) => [row.receiver, row.total, row.head])).toEqual([
      ['fighter_1', 1, 1],
      ['fighter_2', 2, 1],
    ]);
  });

  test('a receiver a stored row names beyond the two fighters follows them, in name order', () => {
    const tallies = tallyReceivedContacts([hit({ actor_track: 'zed' }), hit({ actor_track: 'amy' })]);
    expect(tallies.map((row) => row.receiver)).toEqual(['fighter_1', 'fighter_2', 'amy', 'zed']);
  });

  test('the tally carries no athlete, score or rate', () => {
    const serialized = JSON.stringify(tallyReceivedContacts([hit()]));
    expect(serialized).not.toMatch(/athlete|score|rate|percent/i);
  });
});
