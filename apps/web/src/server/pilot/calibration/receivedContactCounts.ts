import { FIGHTER_TRACKS, RECEIVED_PUNCH_EVENT_CLASS } from './ontology';

// What each fighter TOOK in one annotation set: a tally of its received
// punches (boxing-ontology-0.5; plan PR #2350, "How counts read").
//
// ONE SET, ONE CODER'S LABELS. This counts what the coach labelling the set
// has marked so far, shown beside the set while they work. It is not a
// measurement of any athlete: calibration footage names nobody, and no
// coaching surface or formula reads it (calibration_projects migration;
// OD-2026-09-28-006). Athlete-level "punches taken" is the sparring log's.
//
// NOTHING IS DROPPED. Every received punch lands in exactly one place bucket,
// so the buckets add up to the total. A hit whose place was not seen is its
// own bucket: never counted as head, and never shown as zero.
//
// Pure, and imports only the vocabulary: the labelling page (a client
// component) calls it on the events it already holds.

/** The fields read. AnnotationEventRow and the page's wire event both fit. */
export interface ReceivedContactEvent {
  event_class: string;
  actor_track: string;
  contact_result: string | null;
  contact_zone: string | null;
}

export interface ReceivedContactTally {
  /** The fighter hit: the received punch's actor. */
  receiver: string;
  /** Every received punch this fighter took, in this set. */
  total: number;
  /** HEAD CONTACTS, ALL: zone head, whatever the result -- clean, glancing,
   * a blocked punch driven into the head (guard contact, zone head), or
   * non-target. */
  head: number;
  torso: number;
  /** On the guard or the arms: zone glove, forearm or arm. */
  guardOrArms: number;
  /** Zone non_target. CONTACT_ZONES has no back-of-head token, so a blow to
   * the back of the head is recorded here, not in head (a later vocabulary
   * item; plan PR #2350). */
  nonTarget: number;
  /** Zone unknown: the coach saw it land, not where. */
  placeNotSeen: number;
  /** A stored zone this build does not know (the database allows none):
   * shown rather than dropped, so the buckets still add up. */
  unreadable: number;
  /** CLEAN TARGET HITS (result clean_target_contact), by where they landed.
   * `elsewhere` is a clean hit on any other zone, place not seen included. */
  clean: { head: number; torso: number; elsewhere: number };
}

function emptyTally(receiver: string): ReceivedContactTally {
  return {
    receiver,
    total: 0,
    head: 0,
    torso: 0,
    guardOrArms: 0,
    nonTarget: 0,
    placeNotSeen: 0,
    unreadable: 0,
    clean: { head: 0, torso: 0, elsewhere: 0 },
  };
}

type PlaceBucket = 'head' | 'torso' | 'guardOrArms' | 'nonTarget' | 'placeNotSeen' | 'unreadable';

function placeOf(zone: string | null): PlaceBucket {
  switch (zone) {
    case 'head': return 'head';
    case 'torso': return 'torso';
    case 'glove':
    case 'forearm':
    case 'arm': return 'guardOrArms';
    case 'non_target': return 'nonTarget';
    case 'unknown': return 'placeNotSeen';
    default: return 'unreadable';
  }
}

/**
 * One tally per fighter, Fighter 1 then Fighter 2, each shown even at none
 * taken (a labelled set with no received punch for a fighter is a real
 * reading). Any other receiver a stored row names follows, in name order.
 * Events of any other class are not read.
 */
export function tallyReceivedContacts(events: readonly ReceivedContactEvent[]): ReceivedContactTally[] {
  const byReceiver = new Map<string, ReceivedContactTally>(
    FIGHTER_TRACKS.map((track) => [track, emptyTally(track)]),
  );

  for (const event of events) {
    if (event.event_class !== RECEIVED_PUNCH_EVENT_CLASS) continue;
    const tally = byReceiver.get(event.actor_track) ?? emptyTally(event.actor_track);
    byReceiver.set(event.actor_track, tally);

    tally.total += 1;
    const place = placeOf(event.contact_zone);
    tally[place] += 1;

    if (event.contact_result === 'clean_target_contact') {
      if (place === 'head') tally.clean.head += 1;
      else if (place === 'torso') tally.clean.torso += 1;
      else tally.clean.elsewhere += 1;
    }
  }

  const fighters: readonly string[] = FIGHTER_TRACKS;
  const others = [...byReceiver.keys()].filter((track) => !fighters.includes(track)).sort();
  return [...fighters, ...others].map((track) => byReceiver.get(track) as ReceivedContactTally);
}
