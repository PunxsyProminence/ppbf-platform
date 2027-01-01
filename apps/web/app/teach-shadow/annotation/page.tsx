'use client';

import Link from 'next/link';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import BodyPointCanvas from '@/components/BodyPointCanvas';
import BodyPointMomentPanel from '@/components/BodyPointMomentPanel';
import BodyPointProgress, { readableMissingItem } from '@/components/BodyPointProgress';
import LabellingSessionGate, { LABELLING_RECHECK_MS } from '@/components/LabellingSessionGate';
import RoleStandaloneView from '@/components/RoleStandaloneView';
import { minutesLeft, type LabellingModeState } from '@/components/labellingModeClient';
import { apiBase } from '@/lib/apiBase';
import {
  ANNOTATION_CERTAINTIES,
  BODY_POINT_EDGES_0_4,
  BODY_POINT_ONTOLOGY_VERSIONS,
  BOXING_ONTOLOGY_VERSION_0_4,
  BOXING_ONTOLOGY_VERSION_0_5,
  CONTACT_RESULTS,
  CONTACT_RESULTS_WITH_CONTACT,
  CONTACT_ZONES,
  DEFENSE_TYPES,
  FIGHTER_TRACKS,
  HAND_ROLES,
  PHYSICAL_HANDS,
  PUNCH_TYPES,
  RECEIVED_CONTACT_RESULTS,
  RECEIVED_CONTACT_ZONES,
  RECEIVED_PUNCH_EVENT_CLASS,
  STANCES,
  TARGET_ZONES,
  VISIBILITIES,
  fighterLabel,
  isInVocabulary,
} from '@/src/server/pilot/calibration/ontology';
import { tallyReceivedContacts } from '@/src/server/pilot/calibration/receivedContactCounts';
import {
  STEP_MS,
  clampMsToClip,
  formatDurationMs,
  formatMediaOffset,
  isSpanWithinClip,
  mediaSecondsFromMs,
  msFromMediaSeconds,
} from '@/src/lib/clipTime';
import ClusterNav from '@/components/ClusterNav';
import { Laid, Pulled, useBench } from '../bench';
import s from '../TapeBench.module.css';
import { useUnderTheBar } from '@/components/useUnderTheBar';
import { bringIntoSight } from '../capture/useWordInSight';
import t from './MarkBench.module.css';
import RemarkStart from './RemarkStart';
import { Said, useSaid, type Place, type Word } from './Said';

/**
 * THE ANNOTATION BENCH -- one coach, one clip, one independent reading.
 *
 * WHAT THIS SCREEN IS FOR. Two coaches watch the same six seconds of this
 * gym's own footage and label what they saw, from a fixed vocabulary, without
 * seeing each other's answers. The output is not a scoring of an athlete. Its
 * event labels are a measurement of where trained humans disagree, which is
 * the number PPBF needs before it can say what any automated observation
 * would be worth; its body-point marks (sets of a body-point version) are the
 * hand-made marks PPBF's own pose model will be taught from, with no borrowed
 * tool placing anything first (OD-2026-10-02-011 sections 2 and 3a).
 *
 * FOUR THINGS THIS PAGE IS NOT ALLOWED TO DO, each of which it would be easy
 * to add and each of which would quietly wreck the study:
 *
 *   1. SHOW THE OTHER ANNOTATOR'S WORK. Not their events, not their count, not
 *      "someone else has started". This page asks for the caller's own set and
 *      the server refuses to answer with anybody else's. Independence is the
 *      whole measurement.
 *   2. LET AN ANNOTATOR WANDER OUTSIDE THE CLIP. Every seek, step, scrub and
 *      captured timestamp goes through clampMsToClip. A clip is a sampling
 *      decision about which seconds the study is about, and it is also the
 *      only span of a minor's footage this task justifies watching.
 *   3. EDIT A SUBMITTED SET. Submission is a one-way door enforced by a
 *      database trigger; this page's read-only mode exists so a coach is told
 *      that plainly rather than typing into controls whose saves will bounce.
 *   4. CLAIM FRAME PRECISION. Every offset here is milliseconds. The platform
 *      stores no frame rate and the browser exposes no reliable frame index,
 *      so no control on this page is labelled with a frame number -- see
 *      src/lib/clipTime.ts for the long version.
 *
 * WHERE THE STREAM COMES FROM, AND WHY IT IS NOT THE FILM STUDY ROUTE. The
 * stream comes from /api/pilot/teach-shadow/footage/[videoId]/stream,
 * teaching's own door, gated by requireAnnotator and assertVideoClippable --
 * the same question the cut asks, so footage that stops being clippable gets
 * no new stream link here. (A link already minted lasts until it expires.)
 *
 * This page used to fetch the Film Study video route, the one the coach video
 * console uses. That route refuses take-backed footage (2026-09-25) and only
 * take-backed footage may be cut into a clip (2026-09-24), so every clip this
 * page was allowed to show had a source it could not play. #1018 built the
 * teaching door and wired the cutter to it; this page was left on the old
 * route until TEACH-DATA-01. teachingFootagePlayableContract.test.ts now holds
 * both pages to the teaching door.
 *
 * The safeguarding review link is NOT used and must never be: it exists to
 * let a designated reviewer look at QUARANTINED footage in order to decide
 * about it, and borrowing it for annotation would turn a narrow safeguarding
 * exception into a general way to watch unscanned video of children.
 */

/* ------------------------------------------------------------------ *
 * Wire shapes. Declared here rather than imported from the calibration
 * modules because those import ./db, and importing one as a VALUE from a
 * 'use client' component would pull the Postgres driver into the browser
 * bundle. The ontology module is the exception and is imported directly: it
 * has no imports at all, and a vocabulary retyped into <option> tags is a
 * vocabulary that drifts the moment a second surface renders it. So is
 * receivedContactCounts, which imports only the ontology.
 * ------------------------------------------------------------------ */

interface CalibrationProject {
  calibration_project_id: string;
  name: string;
  ontology_version: string;
  status: string;
}

interface CalibrationClip {
  calibration_clip_id: string;
  calibration_project_id: string;
  video_session_id: string;
  athlete_id: string | null;
  clip_code: string;
  start_ms: number;
  end_ms: number;
  primary_sampling_reason: string;
  playable?: boolean;
}

interface AnnotationSet {
  annotation_set_id: string;
  calibration_clip_id: string;
  annotator_account_id: string;
  ontology_version: string;
  status: string;
  submitted_at: string | null;
  /** 1 for a first reading; a re-mark is 2 or more (the calibration-remark-pass migration). */
  pass_number: number;
}

interface AnnotationEvent {
  event_id: string;
  event_class: string;
  actor_track: string;
  opponent_track: string | null;
  start_ms: number;
  end_ms: number;
  contact_ms: number | null;
  peak_ms: number | null;
  physical_hand: string | null;
  hand_role: string | null;
  stance: string | null;
  punch_type: string | null;
  target_zone: string | null;
  contact_result: string | null;
  contact_zone: string | null;
  defense_type: string | null;
  visibility: string;
  certainty: string;
  combination_group: string | null;
  sequence_order: number | null;
  counter_against_event_id: string | null;
  defends_against_event_id: string | null;
  /** A received punch's link to the punch that landed it (0.5). */
  received_from_event_id?: string | null;
}

/* Body points, as GET /api/pilot/calibration/body-points returns them for a
   set whose version holds them (BODY_POINT_ONTOLOGY_VERSIONS). A 0.1 set is
   never asked: it has no body points, and the page must not change for it. */
interface BodyPoint {
  body_point_id: string;
  point_code: string;
  state: string;
  x_norm: number | null;
  y_norm: number | null;
}

interface BodyMoment {
  body_moment_id: string;
  event_id: string;
  moment_slot: string;
  moment_kind: string;
  observation_ms: number;
  event_start_ms: number;
  event_end_ms: number;
  lead_side: string | null;
  guard_type: string | null;
  source_frame_width_px: number | null;
  source_frame_height_px: number | null;
  points: BodyPoint[];
}

interface BodyData {
  /** The set this was read for. The page shows it only beside that set: a
   * reply that lands after the coach has moved to another clip is not that
   * clip's progress. */
  annotation_set_id: string;
  expected_points: string[] | null;
  moments: BodyMoment[];
  stance_labels: { event_id: string; stance_type: string }[];
  /** What submission would refuse on, in the server's words; [] = would pass. */
  missing: string[];
  /** True once a mark has been written since this list was read: the list
   * is then no longer current, and the submit gate re-reads rather than
   * holding the coach back on it. */
  marks_changed_since_read: boolean;
}

/**
 * The playback link is a 60-minute Azure SAS and NOTHING IN THIS PLATFORM
 * REFRESHES IT. There is no refresh endpoint, no silent re-mint, no retry
 * behind the scenes -- a long annotation session will simply reach the end of
 * the window and the video element will stop being able to fetch.
 *
 * So the page says so, before it happens, and offers the only honest remedy:
 * fetch a new link. Warning five minutes early is the difference between "the
 * player broke" and "the link is about to run out, here is the button". A
 * silent auto-refetch was rejected: it would re-mint a bearer credential for a
 * minor's footage on a timer, for a tab that might be sitting unattended.
 */
const SAS_LIFETIME_MS = 60 * 60 * 1000;
const SAS_WARNING_MS = SAS_LIFETIME_MS - 5 * 60 * 1000;

const PLAYBACK_RATES = [0.25, 0.5, 1, 1.5, 2] as const;

/** An empty option label that reads as a choice not yet made, never as a value. */
const CHOOSE = '— choose —';

type DraftClass = 'punch' | 'defense' | typeof RECEIVED_PUNCH_EVENT_CLASS;

interface EventDraft {
  /** The event being replaced (corrected in place on a 0.5 set), or null for
   * a new one. */
  replacingEventId: string | null;
  eventClass: DraftClass;
  actorTrack: string;
  opponentTrack: string;
  startMs: number;
  endMs: number;
  contactMs: string;
  peakMs: string;
  physicalHand: string;
  handRole: string;
  stance: string;
  punchType: string;
  targetZone: string;
  contactResult: string;
  contactZone: string;
  defenseType: string;
  visibility: string;
  certainty: string;
  combinationGroup: string;
  sequenceOrder: string;
  counterAgainstEventId: string;
  defendsAgainstEventId: string;
  receivedFromEventId: string;
  /** Values the page put in rather than the coach: a new event's default
   * span, and what the last "from which punch" filled. Picking a punch
   * replaces a field only while it is blank or still holds that value
   * (review of plan #2350 RP-4), so a coach's own entry, and an existing
   * event's saved times, are never overwritten. Never sent. */
  autoFilled: AutoFilled;
}

type AutoFilledField = 'opponentTrack' | 'startMs' | 'endMs' | 'contactMs' | 'contactResult' | 'contactZone';
type AutoFilled = Partial<Pick<EventDraft, AutoFilledField>>;

/**
 * A blank event, positioned at the playhead.
 *
 * visibility and certainty start EMPTY and are never pre-filled. They are
 * required on every event, and a default would be answered by the form rather
 * than by the annotator -- which is exactly the fabricated observation the
 * ontology's "reject, never coerce" rule exists to prevent. They are also the
 * two fields that make a disagreement interpretable ("was that a vocabulary
 * problem or a camera angle?"), so a defaulted value would not be a small lie.
 */
function blankDraft(eventClass: DraftClass, atMs: number, clip: CalibrationClip): EventDraft {
  const startMs = clampMsToClip(atMs, clip.start_ms, clip.end_ms);
  // A half-second default span, clamped -- a starting point the annotator
  // adjusts with Mark start / Mark end, not a measurement.
  const endMs = clampMsToClip(startMs + 500, clip.start_ms, clip.end_ms);
  return {
    replacingEventId: null,
    eventClass,
    actorTrack: '',
    opponentTrack: '',
    startMs,
    endMs,
    contactMs: '',
    peakMs: '',
    physicalHand: '',
    handRole: '',
    stance: '',
    punchType: '',
    targetZone: '',
    contactResult: '',
    contactZone: '',
    defenseType: '',
    visibility: '',
    certainty: '',
    combinationGroup: '',
    sequenceOrder: '',
    counterAgainstEventId: '',
    defendsAgainstEventId: '',
    receivedFromEventId: '',
    autoFilled: { startMs, endMs },
  };
}

function draftFromEvent(event: AnnotationEvent): EventDraft {
  return {
    replacingEventId: event.event_id,
    eventClass: event.event_class === 'defense' || event.event_class === RECEIVED_PUNCH_EVENT_CLASS
      ? event.event_class
      : 'punch',
    actorTrack: event.actor_track,
    opponentTrack: event.opponent_track ?? '',
    startMs: event.start_ms,
    endMs: event.end_ms,
    contactMs: event.contact_ms === null ? '' : String(event.contact_ms),
    peakMs: event.peak_ms === null ? '' : String(event.peak_ms),
    physicalHand: event.physical_hand ?? '',
    handRole: event.hand_role ?? '',
    stance: event.stance ?? '',
    punchType: event.punch_type ?? '',
    targetZone: event.target_zone ?? '',
    contactResult: event.contact_result ?? '',
    contactZone: event.contact_zone ?? '',
    defenseType: event.defense_type ?? '',
    visibility: event.visibility,
    certainty: event.certainty,
    combinationGroup: event.combination_group ?? '',
    sequenceOrder: event.sequence_order === null ? '' : String(event.sequence_order),
    counterAgainstEventId: event.counter_against_event_id ?? '',
    defendsAgainstEventId: event.defends_against_event_id ?? '',
    receivedFromEventId: event.received_from_event_id ?? '',
    // Everything on a saved event is the coach's.
    autoFilled: {},
  };
}

/** Vocabulary tokens are stored lower_snake; this is display only. */
function label(token: string): string {
  return token.replace(/_/g, ' ');
}

/** The two fighters as a coach reads them (OD-2026-10-08-005 A-Q10a). */
const actorLabel = fighterLabel;

function describeEvent(event: AnnotationEvent): string {
  if (event.event_class === RECEIVED_PUNCH_EVENT_CLASS) {
    return `took ${label(event.contact_result ?? '')} · on ${label(event.contact_zone ?? '')}`;
  }
  if (event.event_class === 'punch') {
    const parts = [
      label(event.punch_type ?? ''),
      `${label(event.physical_hand ?? '')} hand / ${label(event.hand_role ?? '')}`,
      `at ${label(event.target_zone ?? '')}`,
      label(event.contact_result ?? ''),
    ];
    if (event.contact_zone) parts.push(`reached ${label(event.contact_zone)}`);
    return parts.join(' · ');
  }
  return label(event.defense_type ?? '');
}

/** Which punch a received punch is linked to, in a coach's words. */
function receivedFromText(event: AnnotationEvent, events: readonly AnnotationEvent[]): string {
  if (!event.received_from_event_id) return 'not linked to a punch';
  const punch = events.find((row) => row.event_id === event.received_from_event_id);
  return punch
    ? `from ${actorLabel(punch.actor_track)}'s ${label(punch.punch_type ?? 'punch')} at ${formatMediaOffset(punch.start_ms)}`
    : 'linked to a punch not in this list';
}

/**
 * The punches a received punch may name: a punch in this set that made
 * contact, by the other fighter, that no other received punch names (one per
 * punch); with no receiver chosen yet, either fighter's. The one it names now
 * stays listed. The server and the database hold the same rules; this keeps
 * the list from offering what they would refuse.
 */
function linkablePunches(draft: EventDraft, events: readonly AnnotationEvent[]): AnnotationEvent[] {
  const taken = new Set(
    events
      .filter((row) => row.event_class === RECEIVED_PUNCH_EVENT_CLASS && row.event_id !== draft.replacingEventId)
      .map((row) => row.received_from_event_id)
      .filter((id): id is string => Boolean(id)),
  );
  return events.filter((row) => row.event_id === draft.receivedFromEventId || (
    row.event_class === 'punch'
    && isInVocabulary(CONTACT_RESULTS_WITH_CONTACT, row.contact_result)
    && (draft.actorTrack === '' || row.actor_track !== draft.actorTrack)
    && !taken.has(row.event_id)
  ));
}

/**
 * Picking the punch fills in what the coach would otherwise copy across: its
 * result, zone, contact time and span, who threw it, and the receiver when
 * none is chosen yet. Every field stays editable: a hit's result need not
 * match the punch's (plan #2350, answer A).
 *
 * It fills a field only while that field is blank or still holds what the
 * page put there (EventDraft.autoFilled). A result or zone the coach chose
 * stays; switching punches clears a value the last punch filled and this one
 * has none of; and an existing event's saved times never move, which on a
 * marked event the server would refuse. Unlinking changes nothing else.
 */
function withReceivedFrom(draft: EventDraft, eventId: string, events: readonly AnnotationEvent[]): EventDraft {
  const punch = events.find((row) => row.event_id === eventId);
  if (!punch) return { ...draft, receivedFromEventId: eventId };
  const offered: Required<AutoFilled> = {
    opponentTrack: punch.actor_track,
    startMs: punch.start_ms,
    endMs: punch.end_ms,
    contactMs: punch.contact_ms === null ? '' : String(punch.contact_ms),
    contactResult: isInVocabulary(RECEIVED_CONTACT_RESULTS, punch.contact_result) ? punch.contact_result : '',
    contactZone: isInVocabulary(RECEIVED_CONTACT_ZONES, punch.contact_zone) ? punch.contact_zone : '',
  };
  const next: EventDraft = { ...draft, receivedFromEventId: eventId, autoFilled: { ...draft.autoFilled } };
  for (const field of Object.keys(offered) as AutoFilledField[]) {
    const current = draft[field];
    if (current === '' || current === draft.autoFilled[field]) {
      (next as unknown as Record<AutoFilledField, unknown>)[field] = offered[field];
      (next.autoFilled as unknown as Record<AutoFilledField, unknown>)[field] = offered[field];
    }
  }
  next.actorTrack = draft.actorTrack || (FIGHTER_TRACKS.find((track) => track !== punch.actor_track) ?? '');
  return next;
}

/**
 * A new receiver. A link to that fighter's own punch could never be saved
 * (a received punch names the other fighter's punch), so it is cleared
 * rather than left selected for the server to refuse.
 */
function withReceiver(draft: EventDraft, actorTrack: string, events: readonly AnnotationEvent[]): EventDraft {
  const linked = events.find((row) => row.event_id === draft.receivedFromEventId);
  return {
    ...draft,
    actorTrack,
    receivedFromEventId: linked && linked.actor_track === actorTrack ? '' : draft.receivedFromEventId,
  };
}

/**
 * What each fighter took, in this coach's labels of this clip so far
 * (receivedContactCounts.ts). Every head contact counts, blocked ones too; a
 * hit whose place was not seen is never counted as head. Not a measurement of
 * either athlete.
 */
function ReceivedTally({ events }: { readonly events: readonly AnnotationEvent[] }) {
  const { newLook, lay } = useBench('teachShadow');
  // Turned on its side on a narrow screen (MarkBench.module.css), it is still a table to a screen reader.
  const is = (role: string) => (newLook ? { role } : {});
  const tallies = tallyReceivedContacts(events);
  const unreadable = tallies.reduce((sum, row) => sum + row.unreadable, 0);
  return (
    <div {...lay('mt-[var(--s4)]', t.tally)} data-testid="received-tally">
      <h3 {...lay('t-label', t.small)}>Contacts taken, in your labels of this clip</h3>
      <table {...lay('mt-[var(--s2)] w-full text-left', undefined)} {...is('table')}>
        <thead {...is('rowgroup')}>
          <tr {...is('row')}>
            <th scope="col" className="t-eyebrow" {...is('columnheader')}>Fighter</th>
            <th scope="col" className="t-eyebrow" {...is('columnheader')}>All taken</th>
            <th scope="col" className="t-eyebrow" {...is('columnheader')}>Head, all</th>
            <th scope="col" className="t-eyebrow" {...is('columnheader')}>Torso, all</th>
            <th scope="col" className="t-eyebrow" {...is('columnheader')}>Clean: head / torso / elsewhere</th>
            <th scope="col" className="t-eyebrow" {...is('columnheader')}>Guard or arms</th>
            <th scope="col" className="t-eyebrow" {...is('columnheader')}>Non-target</th>
            <th scope="col" className="t-eyebrow" {...is('columnheader')}>Place not seen</th>
          </tr>
        </thead>
        <tbody {...is('rowgroup')}>
          {tallies.map((row) => (
            <tr key={row.receiver} {...is('row')}>
              <th scope="row" className="t-body" {...is('rowheader')}>{actorLabel(row.receiver)}</th>
              <td className="t-data" {...is('cell')}>{row.total}</td>
              <td className="t-data" {...is('cell')}>{row.head}</td>
              <td className="t-data" {...is('cell')}>{row.torso}</td>
              <td className="t-data" {...is('cell')}>{row.clean.head} / {row.clean.torso} / {row.clean.elsewhere}</td>
              <td className="t-data" {...is('cell')}>{row.guardOrArms}</td>
              <td className="t-data" {...is('cell')}>{row.nonTarget}</td>
              <td className="t-data" {...is('cell')}>{row.placeNotSeen}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {unreadable > 0 ? (
        <p className="t-muted mt-[var(--s2)]">
          {unreadable} {unreadable === 1 ? 'contact carries' : 'contacts carry'} a zone this page does not know; counted in all taken only.
        </p>
      ) : null}
    </div>
  );
}

/** A refusal's message and its machine code, where the route gave one. */
async function readRefusal(response: Response): Promise<{ message: string; code: string | null; missing: string[] }> {
  try {
    const payload = (await response.json()) as { error?: string; code?: string; missing?: unknown };
    return {
      message: payload.error ?? `Request refused (${response.status}).`,
      code: typeof payload.code === 'string' ? payload.code : null,
      // The submit route's own list of what is still to mark, when it refuses
      // an incomplete body-point set.
      missing: Array.isArray(payload.missing) ? payload.missing.filter((item): item is string => typeof item === 'string') : [],
    };
  } catch {
    return { message: `Request refused (${response.status}).`, code: null, missing: [] };
  }
}

async function readError(response: Response): Promise<string> {
  return (await readRefusal(response)).message;
}

/** What an answer carries. Null when it was cut off on its way: a write answered so is no more known than one not answered. */
async function readAnswer<Payload>(response: Response): Promise<Payload | null> {
  try {
    return (await response.json()) as Payload;
  } catch {
    return null;
  }
}

/** Sends a write. Null when no answer came back: then nobody knows whether it was saved, and the page must say that. */
async function send(url: string, init: RequestInit): Promise<Response | null> {
  try {
    return await fetch(url, init);
  } catch {
    return null;
  }
}

/** One placement the coach can take back: what the point was before. */
interface Placement {
  body_moment_id: string;
  point_code: string;
  previous: BodyPoint | null;
}

export default function CoachCalibrationPage() {
  const [projects, setProjects] = useState<CalibrationProject[]>([]);
  const [projectId, setProjectId] = useState('');
  const [clips, setClips] = useState<CalibrationClip[]>([]);
  const [clipId, setClipId] = useState('');
  // What the two pickers' reads came back with, so an empty picker can say
  // what to do first (lane AS-11, app scrub CS-19) without reading a read
  // that failed or never finished as "none".
  const [projectsRead, setProjectsRead] = useState<'loading' | 'loaded' | 'refused' | 'unread'>('loading');
  const [clipsRead, setClipsRead] = useState<'idle' | 'loading' | 'loaded' | 'refused' | 'unread'>('idle');
  // The latest clips read. An answer for a study the coach has since left is
  // dropped, so one study's clips (or its empty list, or its refusal) never
  // land under another.
  const clipsRequestRef = useRef(0);

  const [clip, setClip] = useState<CalibrationClip | null>(null);
  const [project, setProject] = useState<CalibrationProject | null>(null);
  const [annotationSet, setAnnotationSet] = useState<AnnotationSet | null>(null);
  const [events, setEvents] = useState<AnnotationEvent[]>([]);
  const [bodyData, setBodyData] = useState<BodyData | null>(null);
  const [bodyNotice, setBodyNotice] = useState('');

  const [streamUrl, setStreamUrl] = useState('');
  const [streamNotice, setStreamNotice] = useState('');
  const { newLook, lay } = useBench('teachShadow');
  const [bench, setBench] = useState<HTMLDivElement | null>(null);
  useUnderTheBar(newLook ? bench : null);
  const { refusal, setRefusal, sayNotKnown, notice, setNotice, from, stayed } = useSaid();
  /* A write is out. Until it is answered no other clip can be picked and no other form begun: its answer puts a pass on
     screen and shuts the form it was sent from, and over another clip that is one clip's marks saved in another's set. */
  const [busy, setBusy] = useState(false);

  const [currentMs, setCurrentMs] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState(1);
  const [draft, setDraft] = useState<EventDraft | null>(null);
  const [confirmingSubmit, setConfirmingSubmit] = useState(false);
  /** Which form this is, of those opened since the page was: a refusal belongs to one of them. */
  const [formNumber, setFormNumber] = useState(0);
  const openForm = (next: EventDraft) => { setDraft(next); setFormNumber((n) => n + 1); };

  /* Body-point marking: which moment is open on the picture, which point the
     next tap is for, and the placements the coach can take back (local, per
     open moment; cleared when the moment changes). */
  const [activeMomentId, setActiveMomentId] = useState<string | null>(null);
  const [activePointCode, setActivePointCode] = useState<string | null>(null);
  const [undoStack, setUndoStack] = useState<Placement[]>([]);

  /* A delete of an event that holds marks, or that a received punch names,
     waiting for the coach to say so twice: removing the event takes every
     moment, point and stance type on it with it (the body-point tables cascade
     from the event), and that is up to 69 taps; a received punch naming it
     loses its link (F6). */
  const [confirmingEventAction, setConfirmingEventAction] = useState<{ eventId: string; action: 'delete' } | null>(null);

  const videoRef = useRef<HTMLVideoElement>(null);
  /* Which body-points read is the current one. A slow reply from an earlier
     read (another clip, or the same set before an event write) is dropped on
     arrival rather than overwriting what a later read put on screen. */
  const bodyReadToken = useRef(0);
  /* Which clip is being opened, and which video link was asked for last. An answer for a clip the labeller has since left
     is dropped: a late link would play that clip's film under this one's name, and the marks would go to this one. */
  const openingRef = useRef(0);
  const streamRequestRef = useRef(0);
  const leaveClip = useCallback(() => { openingRef.current += 1; streamRequestRef.current += 1; }, []);
  /* On the bench the open moment and the form lie over the list of points, and come and go when an answer does. Whoever is
     in that list by then keeps it where it was, or another point's button comes under the finger: where the row they are
     at stood is noted just before the change (holdList) and made good after the draw. That is the row under the finger;
     with none, the last event that begins in the upper half of the screen, or over it; and none at all where the list
     only shows at the foot of the screen, for there it is what lies over it that is being read. The old look has nothing
     over its list, and no ref to it. */
  const pointsList = useRef<HTMLElement>(null);
  const stood = useRef<{ at: Element; top: number } | null>(null);
  const finger = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => {
    const on = (event: MouseEvent) => { finger.current = { x: event.clientX, y: event.clientY }; };
    const signs = ['pointerdown', 'pointermove', 'wheel'] as const;
    for (const sign of signs) window.addEventListener(sign, on, { capture: true, passive: true });
    return () => { for (const sign of signs) window.removeEventListener(sign, on, { capture: true }); };
  }, []);
  const holdList = useCallback(() => {
    const list = pointsList.current;
    stood.current = null;
    if (!list) return;
    const under = finger.current ? document.elementFromPoint?.(finger.current.x, finger.current.y) : null;
    const at = under && list.contains(under)
      ? under.closest('li') ?? list
      : [list, ...list.querySelectorAll('[data-testid="body-point-event"]')]
        .filter((one) => one.getBoundingClientRect().top <= window.innerHeight / 2).pop();
    if (at) stood.current = { at, top: at.getBoundingClientRect().top };
  }, []);
  useLayoutEffect(() => {
    const was = stood.current;
    stood.current = null;
    if (!was?.at.isConnected) return;
    const moved = was.at.getBoundingClientRect().top - was.top;
    if (moved !== 0) window.scrollBy(0, moved);
  });
  /** Bumped whenever a pass is shown again after a read (showPass). The clip
   * load reads its body points only after the stream link, and skips them if a
   * re-mark or a re-read has shown a pass in the meantime: that pass's own
   * read is the current one. */
  const passShown = useRef(0);

  /* The set is read-only unless it is open and belongs to this session's
     annotator. `null` (no set opened yet) is also read-only -- there is
     nothing to write to -- which is why this is not `status === 'submitted'`.
     Written this way round so a status this build has never heard of fails
     CLOSED rather than open. */
  const canEdit = annotationSet !== null && annotationSet.status === 'in_progress';
  /* Which pass is on screen. Unreadable is null, and then nothing offers a
     re-mark: blinding.ts fails closed on an unreadable pass number too. */
  const passNumber = annotationSet !== null && Number.isInteger(annotationSet.pass_number) && annotationSet.pass_number >= 1
    ? annotationSet.pass_number
    : null;

  /* A set whose version holds body points. Everything below that marks a
     point is behind this; a 0.1 set never sees it. */
  const isBodyPointSet = annotationSet !== null
    && isInVocabulary(BODY_POINT_ONTOLOGY_VERSIONS, annotationSet.ontology_version);
  const bodyDataForSet = annotationSet && bodyData && bodyData.annotation_set_id === annotationSet.annotation_set_id
    ? bodyData
    : null;
  const activeMoment = bodyDataForSet?.moments.find((row) => row.body_moment_id === activeMomentId) ?? null;
  /* A 0.5 set labels received punches, and its events are corrected IN
     PLACE (PATCH), never replaced: a replace cannot keep a received punch's
     link (the events route refuses PUT at either end of one), and an
     in-place edit keeps the body marks as well. 0.1 and 0.4 are unchanged. */
  // A body-point event is corrected in place (PATCH): its marks stay, and the
  // server refuses, by name, a change that needs them gone.
  const editsInPlace = isBodyPointSet;
  const isReceivedSet = annotationSet?.ontology_version === BOXING_ONTOLOGY_VERSION_0_5;
  /* Skeleton lines are defined for 0.4's 23 points, which 0.5 shares
     (ontology.ts); other versions draw dots alone. */
  const skeletonEdges = annotationSet?.ontology_version === BOXING_ONTOLOGY_VERSION_0_4 || isReceivedSet
    ? BODY_POINT_EDGES_0_4
    : [];

  /** How many marks an event holds: its moments, their points, its stance
   * type. Null when the marks have not been read: unknown is not zero. */
  const marksOnEvent = useCallback((eventId: string): { moments: number; points: number; stance: boolean } | null => {
    if (!bodyDataForSet) return null;
    const moments = bodyDataForSet.moments.filter((row) => row.event_id === eventId);
    return {
      moments: moments.length,
      points: moments.reduce((sum, row) => sum + row.points.length, 0),
      stance: bodyDataForSet.stance_labels.some((row) => row.event_id === eventId),
    };
  }, [bodyDataForSet]);

  /* ------------------------------------------------------------------ *
   * Loading
   * ------------------------------------------------------------------ */

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/calibration/projects`, {
          credentials: 'include',
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (!response.ok) {
          setRefusal(await readError(response));
          setProjectsRead('refused');
          return;
        }
        const payload = (await response.json()) as { projects?: CalibrationProject[] };
        setProjects(payload.projects ?? []);
        setProjectsRead('loaded');
      } catch {
        // Aborted or offline. The picker degrades to empty rather than
        // asserting that this gym runs no calibration studies; offline, the
        // page says the studies could not be read.
        if (!controller.signal.aborted) setProjectsRead('unread');
      }
    })();
    return () => controller.abort();
  }, [setRefusal]);

  const loadClips = useCallback(async (nextProjectId: string) => {
    const request = ++clipsRequestRef.current;
    const stale = () => clipsRequestRef.current !== request;
    setClips([]);
    setClipId('');
    setClipsRead(nextProjectId ? 'loading' : 'idle');
    if (!nextProjectId) return;
    try {
      const response = await fetch(
        `${apiBase()}/api/pilot/calibration/clips?calibration_project_id=${encodeURIComponent(nextProjectId)}`,
        { credentials: 'include' },
      );
      if (stale()) return;
      if (!response.ok) {
        const message = await readError(response);
        if (stale()) return;
        setRefusal(message);
        setClipsRead('refused');
        return;
      }
      const payload = (await response.json()) as { clips?: CalibrationClip[] };
      if (stale()) return;
      setClips(payload.clips ?? []);
      setClipsRead('loaded');
    } catch {
      // Offline: no line is shown, because no clips were read.
      if (!stale()) setClipsRead('unread');
    }
  }, [setRefusal]);

  /**
   * The stream, from teaching's own playback door -- never the Film Study
   * video route, which refuses every clip this page can legally show.
   *
   * Called on clip open and again whenever the annotator asks for a fresh
   * link. Nothing else calls it: there is no timer that re-mints, because
   * re-minting a bearer credential for a minor's footage on a schedule is not
   * a thing a page should do while nobody is looking at it.
   */
  const loadStream = useCallback(async (videoSessionId: string) => {
    const request = ++streamRequestRef.current;
    const stale = () => streamRequestRef.current !== request;
    setStreamNotice('');
    setStreamUrl('');
    const response = await fetch(
      `${apiBase()}/api/pilot/teach-shadow/footage/${encodeURIComponent(videoSessionId)}/stream`,
      { credentials: 'include', cache: 'no-store' },
    );
    if (stale()) return;
    if (!response.ok) {
      // The teaching door answers 404 for "not there", "not yours" and "no
      // longer clippable" alike, on purpose. Reported as-is rather than
      // guessed at.
      const message = await readError(response);
      if (!stale()) setStreamNotice(message);
      return;
    }
    const payload = (await response.json()) as { stream_url?: string };
    if (stale()) return;
    setStreamUrl(payload.stream_url ?? '');
  }, []);

  /**
   * The set's body-point marks and the server's own list of what is still
   * missing. Asked ONLY for a set whose version holds body points: a 0.1 set
   * has none, and asking would be a new call on a page that must behave for
   * 0.1 exactly as it did before body points existed. Re-read after every
   * event write, because replacing or deleting an event takes its moments,
   * points and stance type with it, and the progress shown must be the
   * database's, never the page's memory of it.
   *
   * A failure here is shown beside the body-point section, not as the page's
   * refusal: the events, the player and the forms are unaffected by it.
   */
  const loadBodyData = useCallback(async (
    set: AnnotationSet | null,
    options: { keep?: boolean } = {},
  ): Promise<BodyData | null> => {
    const token = bodyReadToken.current + 1;
    bodyReadToken.current = token;
    // Cleared first, not replaced on arrival, after an event write: between
    // the write and the re-read, the old marks would sit beside the new event
    // list and the totals would be wrong. An empty panel for one round trip
    // is honest. A re-read that follows a body-point write (`keep`) leaves
    // the marks on screen instead: the event list did not change, and
    // unmounting the panel and the picture for every lead-side pick would
    // throw the coach's scroll and focus away.
    if (!options.keep) setBodyData(null);
    setBodyNotice('');
    if (!set || !isInVocabulary(BODY_POINT_ONTOLOGY_VERSIONS, set.ontology_version)) {
      return null;
    }
    try {
      const response = await fetch(
        `${apiBase()}/api/pilot/calibration/body-points?annotation_set_id=${encodeURIComponent(set.annotation_set_id)}`,
        { credentials: 'include', cache: 'no-store' },
      );
      if (bodyReadToken.current !== token) return null;
      if (!response.ok) {
        setBodyNotice(await readError(response));
        return null;
      }
      const payload = (await response.json()) as Partial<BodyData>;
      if (bodyReadToken.current !== token) return null;
      const data: BodyData = {
        annotation_set_id: set.annotation_set_id,
        expected_points: payload.expected_points ?? null,
        moments: payload.moments ?? [],
        stance_labels: payload.stance_labels ?? [],
        missing: payload.missing ?? [],
        marks_changed_since_read: false,
      };
      holdList();
      setBodyData(data);
      setConfirmingSubmit(false);
      // Returned as well as stored, for a caller that must act on the fresh
      // answer in the same breath (the submit gate), not on a render later.
      return data;
    } catch {
      // Offline, aborted, or a body that was not JSON. The events and the
      // player are unaffected; the panel says the marks could not be read.
      if (bodyReadToken.current !== token) return null;
      setBodyNotice('The body-point marks could not be read. Reload the clip to try again.');
      return null;
    }
  }, [holdList]);

  const loadWorkspace = useCallback(async (nextClipId: string) => {
    leaveClip();
    const opening = openingRef.current;
    const stale = () => openingRef.current !== opening;
    setRefusal('');
    setNotice('');
    setDraft(null);
    setConfirmingSubmit(false);
    setConfirmingEventAction(null);
    setAnnotationSet(null);
    setEvents([]);
    setBodyData(null);
    setBodyNotice('');
    setClip(null);
    setStreamUrl('');
    setStreamNotice('');
    if (!nextClipId) return;

    const response = await fetch(
      `${apiBase()}/api/pilot/calibration/annotation-set?calibration_clip_id=${encodeURIComponent(nextClipId)}`,
      { credentials: 'include', cache: 'no-store' },
    );
    if (stale()) return;
    if (!response.ok) {
      const message = await readError(response);
      if (!stale()) setRefusal(message);
      return;
    }
    const payload = (await response.json()) as {
      project?: CalibrationProject | null;
      clip?: CalibrationClip;
      set?: AnnotationSet | null;
      events?: AnnotationEvent[];
    };
    if (stale()) return;
    if (!payload.clip) {
      setRefusal('The workspace came back without a clip.');
      return;
    }
    setProject(payload.project ?? null);
    setClip(payload.clip);
    setAnnotationSet(payload.set ?? null);
    setEvents(payload.events ?? []);
    setCurrentMs(payload.clip.start_ms);
    const shownBefore = passShown.current;
    await loadStream(payload.clip.video_session_id);
    if (stale() || passShown.current !== shownBefore) return;
    await loadBodyData(payload.set ?? null);
  }, [leaveClip, loadBodyData, loadStream, setNotice, setRefusal]);

  /** The caller's latest pass on a clip and its events, read again, or the
   * refusal's sentence. Nothing on screen changes. */
  const readLatestPass = useCallback(async (currentClipId: string): Promise<
    { set: AnnotationSet | null; events: AnnotationEvent[] } | { refusal: string }
  > => {
    const response = await fetch(
      `${apiBase()}/api/pilot/calibration/annotation-set?calibration_clip_id=${encodeURIComponent(currentClipId)}`,
      { credentials: 'include', cache: 'no-store' },
    );
    if (!response.ok) return { refusal: await readError(response) };
    const payload = (await response.json()) as {
      set?: AnnotationSet | null;
      events?: AnnotationEvent[];
    };
    return { set: payload.set ?? null, events: payload.events ?? [] };
  }, []);

  const showPass = useCallback(async (set: AnnotationSet | null, shownEvents: AnnotationEvent[]) => {
    passShown.current += 1;
    setAnnotationSet(set);
    setEvents(shownEvents);
    await loadBodyData(set);
  }, [loadBodyData]);

  const reloadEvents = useCallback(async (currentClipId: string) => {
    const latest = await readLatestPass(currentClipId).catch(() => null);
    if (latest === null) {
      // Not a refusal of what was just saved: that is said, and stands.
      sayNotKnown('This screen could not read the clip again.');
      return;
    }
    if ('refusal' in latest) {
      setRefusal(latest.refusal);
      return;
    }
    await showPass(latest.set, latest.events);
  }, [readLatestPass, sayNotKnown, showPass, setRefusal]);

  /**
   * A write that got no answer: it may be saved and it may not. Said at once, then the pass is read again so that the
   * page shows what the server holds, and the words say whether that read worked. What was typed stays in its form.
   */
  const notKnown = useCallback(async (what: string, currentClipId: string, next = '') => {
    const words = `It is not known whether ${what}.`;
    sayNotKnown(words);
    const latest = await readLatestPass(currentClipId).catch(() => null);
    if (latest === null || 'refusal' in latest) {
      sayNotKnown(`${words} This screen could not read the clip again.`);
      return;
    }
    await showPass(latest.set, latest.events);
    sayNotKnown(`${words} The clip has been read again.${next}`);
  }, [readLatestPass, sayNotKnown, showPass]);

  /* ------------------------------------------------------------------ *
   * Transport. Every position that reaches the media element or a form
   * field has been through clampMsToClip first.
   * ------------------------------------------------------------------ */

  const seekTo = useCallback((ms: number) => {
    const activeClip = clip;
    if (!activeClip) return;
    const target = clampMsToClip(ms, activeClip.start_ms, activeClip.end_ms);
    setCurrentMs(target);
    const element = videoRef.current;
    if (element) {
      try {
        element.currentTime = mediaSecondsFromMs(target);
      } catch {
        // Some environments refuse a seek before metadata has loaded. The
        // page's own notion of the playhead is already correct, and the
        // loadedmetadata handler seeks again.
      }
    }
  }, [clip]);

  const handleTimeUpdate = useCallback(() => {
    const element = videoRef.current;
    const activeClip = clip;
    if (!element || !activeClip) return;
    const ms = msFromMediaSeconds(element.currentTime);

    /* THE FENCE. Playback that has run past the clip's end is stopped and
       pulled back, rather than allowed to continue into footage this study
       never sampled. Checked on every timeupdate rather than trusting the
       initial seek, because the native controls, a keyboard scrub and a
       loop can all move the element without going through seekTo. */
    if (ms > activeClip.end_ms) {
      try {
        element.pause();
      } catch {
        // Environments without media support: the seek below still fences.
      }
      setPlaying(false);
      seekTo(activeClip.end_ms);
      return;
    }
    if (ms < activeClip.start_ms) {
      seekTo(activeClip.start_ms);
      return;
    }
    setCurrentMs(ms);
  }, [clip, seekTo]);

  const togglePlay = useCallback(() => {
    const element = videoRef.current;
    if (!element) return;
    try {
      if (playing) {
        element.pause();
        setPlaying(false);
      } else {
        const started = element.play() as unknown as Promise<void> | undefined;
        if (started && typeof started.catch === 'function') {
          started.catch(() => setPlaying(false));
        }
        setPlaying(true);
      }
    } catch {
      setPlaying(false);
    }
  }, [playing]);

  /**
   * Playback speed, only where the browser actually has it.
   *
   * `playbackRate` is settable on every current browser but the property is
   * not guaranteed by the platform the way currentTime is, and a select that
   * silently does nothing is worse than no select. The control is rendered
   * only when the element has the property, and the write is guarded because
   * some pipelines throw rather than ignore an unsupported rate.
   */
  const applyRate = useCallback((next: number) => {
    setRate(next);
    const element = videoRef.current;
    if (!element || !('playbackRate' in element)) return;
    try {
      element.playbackRate = next;
    } catch {
      setStreamNotice('This browser refused that playback speed. Playing at normal speed.');
      setRate(1);
    }
  }, []);

  /* ------------------------------------------------------------------ *
   * Writes
   * ------------------------------------------------------------------ */

  const startSet = useCallback(async () => {
    if (!clip) return;
    setBusy(true);
    setRefusal('');
    try {
      const response = await send(`${apiBase()}/api/pilot/calibration/annotation-set`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ calibration_clip_id: clip.calibration_clip_id }),
      });
      if (!response) {
        await notKnown('your annotation set was opened', clip.calibration_clip_id);
        return;
      }
      if (!response.ok) {
        setRefusal(await readError(response));
        return;
      }
      const payload = await readAnswer<{ set?: AnnotationSet }>(response);
      if (!payload) {
        await notKnown('your annotation set was opened', clip.calibration_clip_id);
        return;
      }
      setAnnotationSet(payload.set ?? null);
      setNotice('Your annotation set is open. Nobody else can see it until you submit.');
      await loadBodyData(payload.set ?? null);
    } finally {
      setBusy(false);
    }
  }, [clip, loadBodyData, notKnown, setNotice, setRefusal]);

  /* A re-mark (item 3). The server opens the next pass, empty, and from then
     on serves its annotator only that pass (blinding.ts rule 1). So:
     - the page first reads the clip again. If another screen has re-marked
       it since, this screen shows the latest pass and asks for nothing, so
       it never opens pass 3 under a sentence that says pass 2;
     - once the request is sent, the shown pass leaves the screen whatever the
       answer, and the latest pass is read again. A refusal can come after the
       server opened the next pass (an audit failure, another window), and a
       lost answer says nothing either way; only the re-read can tell. */
  const remarkSet = useCallback(async () => {
    if (!clip || !annotationSet) return;
    const clipId = clip.calibration_clip_id;
    const shown = annotationSet;
    const unreadable = 'This screen could not read the clip again.';
    setBusy(true);
    setRefusal('');
    setNotice('');
    try {
      const before = await readLatestPass(clipId).catch(() => ({ refusal: unreadable }));
      if ('refusal' in before) {
        setRefusal(before.refusal);
        return;
      }
      if (before.set?.annotation_set_id !== shown.annotation_set_id || before.set.status !== 'submitted') {
        await showPass(before.set, before.events);
        setNotice('This clip changed on another screen. This screen now shows your latest pass, and nothing was re-marked.');
        return;
      }
      let refused = '';
      try {
        const response = await fetch(`${apiBase()}/api/pilot/calibration/annotation-set`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ calibration_clip_id: clipId, remark: true }),
        });
        if (!response.ok) refused = await readError(response);
      } catch {
        refused = 'The re-mark got no answer.';
      }
      setDraft(null);
      setConfirmingSubmit(false);
      setConfirmingEventAction(null);
      setActiveMomentId(null);
      setActivePointCode(null);
      setUndoStack([]);
      await showPass(null, []);
      const after = await readLatestPass(clipId).catch(() => ({ refusal: unreadable }));
      if ('refusal' in after) {
        setRefusal([refused, after.refusal, 'Reload the page to see your latest pass.'].filter(Boolean).join(' '));
        return;
      }
      await showPass(after.set, after.events);
      if (refused) {
        setRefusal(refused);
        return;
      }
      if (after.set && after.set.status === 'in_progress' && after.set.pass_number > shown.pass_number) {
        setNotice(after.events.length === 0
          ? `Pass ${after.set.pass_number} is open and empty. Mark the clip as you see it now.`
          : `Pass ${after.set.pass_number} was already open and holds what you marked in it. Carry on marking the clip as you see it now.`);
      }
    } finally {
      setBusy(false);
    }
  }, [annotationSet, clip, readLatestPass, showPass, setNotice, setRefusal]);

  const saveDraft = useCallback(async () => {
    if (!draft || !annotationSet || !clip) return;
    setRefusal('');
    setNotice('');

    /* Refused here as well as server-side so the annotator is told at the
       moment they press Save, with the marks still on screen. The server and
       the CHECK constraint below it refuse the same span; this is not the
       enforcement. */
    if (!isSpanWithinClip(draft.startMs, draft.endMs, clip.start_ms, clip.end_ms)) {
      setRefusal(
        `An event must run forward and stay inside the clip (${formatMediaOffset(clip.start_ms)} to ${formatMediaOffset(clip.end_ms)}).`,
      );
      return;
    }

    /* On a body-point set a punch that made contact must carry its contact
       time: the middle moment is marked AT contact (OD-2026-10-02-011 3a)
       and the database refuses the event without it. Told here, with the
       form still on screen; the server refuses the same thing. */
    if (isBodyPointSet && draft.eventClass === 'punch') {
      const madeContact = isInVocabulary(CONTACT_RESULTS_WITH_CONTACT, draft.contactResult);
      const hasContactTime = draft.contactMs.trim() !== '';
      if (madeContact && !hasContactTime) {
        setRefusal(`A punch marked "${label(draft.contactResult)}" needs its contact time (ms, video time): the middle moment is marked at contact.`);
        return;
      }
      // The same rule the other way (the database holds both directions): a
      // miss, or a punch the coach cannot tell landed, is marked at full
      // extension and carries no contact time.
      if (!madeContact && hasContactTime && draft.contactResult !== '') {
        setRefusal(`A punch marked "${label(draft.contactResult)}" carries no contact time: clear the contact field, or change the result.`);
        return;
      }
    }

    /* A received punch always made contact, so it always carries the time
       it landed: its middle moment is marked then. The server refuses the
       same thing. */
    if (draft.eventClass === RECEIVED_PUNCH_EVENT_CLASS && draft.contactMs.trim() === '') {
      setRefusal('A received punch needs its contact time (ms, video time): the middle moment is marked when it landed.');
      return;
    }

    const isReceived = draft.eventClass === RECEIVED_PUNCH_EVENT_CLASS;
    const body = {
      annotation_set_id: annotationSet.annotation_set_id,
      event_id: draft.replacingEventId ?? undefined,
      event_class: draft.eventClass,
      actor_track: draft.actorTrack,
      opponent_track: draft.opponentTrack,
      start_ms: draft.startMs,
      end_ms: draft.endMs,
      contact_ms: draft.contactMs,
      // Stance and peak are 0.1 fields; a body-point set records the lead
      // side per moment and has no peak, and the database refuses either.
      peak_ms: isBodyPointSet ? '' : draft.peakMs,
      physical_hand: isReceived ? '' : draft.physicalHand,
      hand_role: isReceived ? '' : draft.handRole,
      stance: isBodyPointSet ? '' : draft.stance,
      punch_type: draft.eventClass === 'punch' ? draft.punchType : '',
      target_zone: draft.eventClass === 'punch' ? draft.targetZone : '',
      contact_result: draft.eventClass !== 'defense' ? draft.contactResult : '',
      contact_zone: draft.eventClass !== 'defense' ? draft.contactZone : '',
      defense_type: draft.eventClass === 'defense' ? draft.defenseType : '',
      visibility: draft.visibility,
      certainty: draft.certainty,
      combination_group: draft.eventClass === 'punch' ? draft.combinationGroup : '',
      sequence_order: draft.eventClass === 'punch' ? draft.sequenceOrder : '',
      counter_against_event_id: draft.eventClass === 'punch' ? draft.counterAgainstEventId : '',
      defends_against_event_id: draft.eventClass === 'defense' ? draft.defendsAgainstEventId : '',
      // Only a received punch sends the key: on an in-place edit an absent key
      // leaves the stored value, and only a received punch holds one.
      ...(isReceived ? { received_from_event_id: draft.receivedFromEventId } : {}),
    };

    setBusy(true);
    try {
      const response = await send(`${apiBase()}/api/pilot/calibration/events`, {
        method: !draft.replacingEventId ? 'POST' : editsInPlace ? 'PATCH' : 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!response) {
        await notKnown(
          `the ${label(draft.eventClass)} at ${formatMediaOffset(draft.startMs)} was saved`,
          clip.calibration_clip_id,
          ' Look for it in the list before you save it again.',
        );
        return;
      }
      if (!response.ok) {
        setRefusal(await readError(response));
        return;
      }
      holdList();
      setDraft(null);
      setNotice(!draft.replacingEventId ? 'Event recorded.' : editsInPlace ? 'Event corrected.' : 'Event replaced.');
      await reloadEvents(clip.calibration_clip_id);
    } finally {
      setBusy(false);
    }
  }, [annotationSet, clip, draft, isBodyPointSet, editsInPlace, holdList, notKnown, reloadEvents, setNotice, setRefusal]);

  const removeEvent = useCallback(async (eventId: string) => {
    if (!annotationSet || !clip) return;
    setBusy(true);
    setRefusal('');
    setNotice('');
    try {
      const response = await send(`${apiBase()}/api/pilot/calibration/events`, {
        method: 'DELETE',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          annotation_set_id: annotationSet.annotation_set_id,
          event_id: eventId,
        }),
      });
      if (!response) {
        const gone = events.find((row) => row.event_id === eventId);
        await notKnown(
          gone ? `the ${label(gone.event_class)} at ${formatMediaOffset(gone.start_ms)} was removed` : 'that event was removed',
          clip.calibration_clip_id,
        );
        return;
      }
      if (!response.ok) {
        setRefusal(await readError(response));
        return;
      }
      setNotice('Event removed.');
      await reloadEvents(clip.calibration_clip_id);
    } finally {
      setBusy(false);
    }
  }, [annotationSet, clip, events, notKnown, reloadEvents, setNotice, setRefusal]);

  /* ------------------------------------------------------------------ *
   * Body-point writes. Each goes to its own route; the response is folded
   * into the page's copy of the set's marks so a tap does not cost a full
   * re-read, and a full re-read happens whenever a moment is opened, closed
   * or removed and whenever the server says the event under it changed.
   * The server, and the database under it, refuse everything these send
   * wrongly; nothing here is the enforcement.
   * ------------------------------------------------------------------ */

  /** The next point in marking order that has no mark on this moment. */
  const nextUnmarked = useCallback((moment: BodyMoment, expected: readonly string[]): string | null => {
    const marked = new Set(moment.points.map((point) => point.point_code));
    return expected.find((code) => !marked.has(code)) ?? null;
  }, []);

  const replaceMoment = useCallback((updated: BodyMoment) => {
    setBodyData((current) => current && ({
      ...current,
      moments: current.moments.map((row) => (row.body_moment_id === updated.body_moment_id ? updated : row)),
      marks_changed_since_read: true,
    }));
    // A mark changed under an offered confirmation: ask again, on a fresh list.
    setConfirmingSubmit(false);
  }, []);

  const bodyWrite = useCallback(async (
    path: string,
    method: 'POST' | 'PUT' | 'DELETE',
    body: Record<string, unknown>,
  ): Promise<{ ok: true; payload: Record<string, unknown> } | { ok: false; code: string | null; message: string; notKnown?: true }> => {
    if (!annotationSet) return { ok: false, code: null, message: 'No set is open.' };
    const put = () => send(`${apiBase()}/api/pilot/calibration/body-points${path}`, {
      method,
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ annotation_set_id: annotationSet.annotation_set_id, ...body }),
    });
    // No answer: the marks are read again, so that the page shows the server's, and the words say whether that worked.
    const lost = async () => {
      const words = 'It is not known whether that was saved.';
      sayNotKnown(words);
      const fresh = await loadBodyData(annotationSet, { keep: true });
      return { ok: false as const, code: null, message: `${words} ${fresh ? 'The marks have been read again.' : 'The marks could not be read again.'}`, notKnown: true as const };
    };
    const landed = async (answer: Response) => {
      const payload = await readAnswer<Record<string, unknown>>(answer);
      return payload ? { ok: true as const, payload } : lost();
    };
    let response = await put();
    if (!response) return lost();
    if (!response.ok) {
      let refusal = await readRefusal(response);
      // Two writes crossed on the server: the second is sent once more.
      if (refusal.code === 'CALIBRATION_BODY_POINTS_WRITE_RACE') {
        response = await put();
        if (!response) return lost();
        if (response.ok) return landed(response);
        refusal = await readRefusal(response);
      }
      if (refusal.code === 'CALIBRATION_BODY_MOMENT_EVENT_CHANGED' && clip) {
        // The event under the moment was replaced or removed (another tab):
        // what the page shows is no longer there. Reload everything.
        setActiveMomentId(null);
        setUndoStack([]);
        setNotice('That event changed since this page was loaded. Reloaded.');
        await reloadEvents(clip.calibration_clip_id);
      }
      return { ok: false, code: refusal.code, message: refusal.message };
    }
    return landed(response);
  }, [annotationSet, clip, loadBodyData, reloadEvents, sayNotKnown, setNotice]);

  /** What a body-point write that did not go through says: a refusal, or that nobody knows. */
  const sayWhy = useCallback((result: { message: string; notKnown?: true }) => {
    if (result.notKnown) sayNotKnown(result.message);
    else setRefusal(result.message);
  }, [sayNotKnown, setRefusal]);

  /** Pause on the moment's time: the picture the coach marks. The browser
   * shows its nearest frame to that time; the stored time is the moment's. */
  const holdOnMoment = useCallback((observationMs: number) => {
    try {
      videoRef.current?.pause();
    } catch {
      // No media support: the seek below still positions the page's playhead.
    }
    setPlaying(false);
    seekTo(observationMs);
  }, [seekTo]);

  /** Opens the picture on a moment: marks are read fresh first, so the panel
   * starts from the database's points, not the page's memory of them; then
   * the video is held on the moment's time. */
  const selectMoment = useCallback(async (moment: Pick<BodyMoment, 'body_moment_id' | 'observation_ms'>) => {
    if (!annotationSet) return;
    const opening = openingRef.current;
    await loadBodyData(annotationSet, { keep: true });
    // Another clip was picked meanwhile: its film is not wound to this one's moment.
    if (openingRef.current !== opening) return;
    holdList();
    setActiveMomentId(moment.body_moment_id);
    setUndoStack([]);
    setActivePointCode(null);
    holdOnMoment(moment.observation_ms);
  }, [annotationSet, holdList, holdOnMoment, loadBodyData]);

  /* THE HOLD. A tap is a mark AT THE MOMENT (OD-2026-10-02-011 3a), so the
     picture must be the moment's. "Held" means paused with the playhead on
     the moment's time, within one fine step: the browser seeks to its
     nearest frame and reports that time back, which is tens of milliseconds
     off the whole-number moment on some files, and a hold that demanded
     equality would never be satisfied there. A scrub or a step away from the
     moment, even paused, lifts the hold and taps place nothing until the
     coach goes back. */
  const heldOnMoment = activeMoment !== null
    && !playing
    && Math.abs(currentMs - activeMoment.observation_ms) <= STEP_MS.fine;

  /* The point the next tap is for: the coach's own pick when they made one
     (and it is still on this moment), otherwise the first unmarked point in
     marking order. Derived, not stored, so it is never stale after a mark. */
  const pointToPlace = activeMoment && bodyDataForSet?.expected_points
    ? (activePointCode && bodyDataForSet.expected_points.includes(activePointCode)
      ? activePointCode
      : nextUnmarked(activeMoment, bodyDataForSet.expected_points))
    : null;

  const openMoment = useCallback(async (event: AnnotationEvent, slot: string) => {
    if (!annotationSet) return;
    setBusy(true);
    setRefusal('');
    setNotice('');
    try {
      const body: Record<string, unknown> = { event_id: event.event_id, moment_slot: slot };
      // Only a middle moment of an event with no contact time takes a time:
      // the coach's playhead, held inside the event. Every other moment's
      // time is the server's (resolveMomentTiming in bodyPoints.ts).
      if (slot === 'middle' && event.contact_ms === null) {
        body.observation_ms = Math.round(Math.min(Math.max(currentMs, event.start_ms), event.end_ms));
      }
      const element = videoRef.current;
      if (element && element.videoWidth > 0 && element.videoHeight > 0) {
        body.source_frame_width_px = element.videoWidth;
        body.source_frame_height_px = element.videoHeight;
      }
      const result = await bodyWrite('/moments', 'POST', body);
      if (!result.ok) {
        if (result.code === 'CALIBRATION_BODY_MOMENT_SLOT_TAKEN') {
          // Already open (a second tab, or a lost reply): read it back and
          // mark on it rather than telling the coach no.
          await loadBodyData(annotationSet);
          setNotice('That moment was already open. Showing it.');
          return;
        }
        sayWhy(result);
        return;
      }
      const moment = result.payload.moment as BodyMoment | undefined;
      if (moment) await selectMoment(moment);
    } finally {
      setBusy(false);
    }
  }, [annotationSet, bodyWrite, currentMs, loadBodyData, selectMoment, setNotice, setRefusal, sayWhy]);

  const closeMoment = useCallback(async () => {
    if (busy) return;
    setActiveMomentId(null);
    setActivePointCode(null);
    setUndoStack([]);
    if (annotationSet) await loadBodyData(annotationSet, { keep: true });
  }, [annotationSet, busy, loadBodyData]);

  const removeMoment = useCallback(async (momentId: string) => {
    if (!annotationSet) return;
    setBusy(true);
    setRefusal('');
    try {
      const result = await bodyWrite('/moments', 'DELETE', { body_moment_id: momentId });
      // A second DELETE is a 404: the moment is gone either way.
      if (!result.ok && !result.message.startsWith('Not found')) {
        sayWhy(result);
        return;
      }
      holdList();
      if (activeMomentId === momentId) {
        setActiveMomentId(null);
        setActivePointCode(null);
        setUndoStack([]);
      }
      setNotice('Moment removed, with its points.');
      await loadBodyData(annotationSet, { keep: true });
    } finally {
      setBusy(false);
    }
  }, [activeMomentId, annotationSet, bodyWrite, holdList, loadBodyData, setNotice, setRefusal, sayWhy]);

  /** One point, one request: placed with its picture fraction, or not
   * visible with none. The server answers with every point on the moment.
   * Returns whether the write landed, so an undo pops its entry only then. */
  const markPoint = useCallback(async (
    pointCode: string,
    mark: { state: 'placed'; x_norm: number; y_norm: number } | { state: 'not_visible' },
    recordUndo: boolean,
  ): Promise<boolean> => {
    if (!activeMoment) return false;
    setBusy(true);
    setRefusal('');
    try {
      const previous = activeMoment.points.find((p) => p.point_code === pointCode) ?? null;
      const result = await bodyWrite('/points', 'PUT', {
        body_moment_id: activeMoment.body_moment_id,
        points: [{ point_code: pointCode, ...mark }],
      });
      if (!result.ok) {
        sayWhy(result);
        return false;
      }
      const points = (result.payload.points as BodyPoint[] | undefined) ?? [];
      const updated = { ...activeMoment, points };
      replaceMoment(updated);
      if (recordUndo) {
        setUndoStack((stack) => [...stack, { body_moment_id: activeMoment.body_moment_id, point_code: pointCode, previous }]);
      }
      // Back to "the next unmarked point": when every point is marked the
      // panel says so and the coach sets the lead side and guard.
      setActivePointCode(null);
      return true;
    } finally {
      setBusy(false);
    }
  }, [activeMoment, bodyWrite, replaceMoment, setRefusal, sayWhy]);

  /** Unmarks a point. On the undo stack like a placement, so that undoing
   * after a Clear puts the mark back rather than resurrecting an older one. */
  const clearPoint = useCallback(async (pointCode: string, recordUndo: boolean): Promise<boolean> => {
    if (!activeMoment) return false;
    setBusy(true);
    setRefusal('');
    try {
      const previous = activeMoment.points.find((p) => p.point_code === pointCode) ?? null;
      const result = await bodyWrite('/points', 'DELETE', {
        body_moment_id: activeMoment.body_moment_id,
        point_code: pointCode,
      });
      if (!result.ok && !result.message.startsWith('Not found')) {
        sayWhy(result);
        return false;
      }
      const updated = { ...activeMoment, points: activeMoment.points.filter((p) => p.point_code !== pointCode) };
      replaceMoment(updated);
      if (recordUndo && previous) {
        setUndoStack((stack) => [...stack, { body_moment_id: activeMoment.body_moment_id, point_code: pointCode, previous }]);
      }
      setActivePointCode(pointCode);
      return true;
    } finally {
      setBusy(false);
    }
  }, [activeMoment, bodyWrite, replaceMoment, setRefusal, sayWhy]);

  /** Takes back the last change to a point on this moment: the point goes
   * back to what it was before (its earlier mark, or no mark at all). The
   * entry leaves the stack only once the write has landed, so a failed undo
   * can be tried again. */
  const undoPlacement = useCallback(async () => {
    const last = undoStack[undoStack.length - 1];
    if (!last || !activeMoment || busy || last.body_moment_id !== activeMoment.body_moment_id) return;
    let landed: boolean;
    if (last.previous === null) {
      landed = await clearPoint(last.point_code, false);
    } else {
      const previous = last.previous;
      landed = await markPoint(
        last.point_code,
        previous.state === 'placed' && previous.x_norm !== null && previous.y_norm !== null
          ? { state: 'placed', x_norm: previous.x_norm, y_norm: previous.y_norm }
          : { state: 'not_visible' },
        false,
      );
    }
    if (landed) setUndoStack((stack) => stack.slice(0, -1));
  }, [activeMoment, busy, clearPoint, markPoint, undoStack]);

  const relabelMoment = useCallback(async (field: 'lead_side' | 'guard_type', value: string) => {
    if (!activeMoment) return;
    setBusy(true);
    setRefusal('');
    try {
      const result = await bodyWrite('/moments', 'PUT', { body_moment_id: activeMoment.body_moment_id, [field]: value });
      if (!result.ok) {
        sayWhy(result);
        return;
      }
      const moment = result.payload.moment as BodyMoment | undefined;
      if (moment) replaceMoment({ ...moment, points: activeMoment.points });
    } finally {
      setBusy(false);
    }
  }, [activeMoment, bodyWrite, replaceMoment, setRefusal, sayWhy]);

  const setStanceType = useCallback(async (eventId: string, stanceType: string) => {
    if (!annotationSet) return;
    setBusy(true);
    setRefusal('');
    try {
      const result = stanceType
        ? await bodyWrite('/stance', 'PUT', { event_id: eventId, stance_type: stanceType })
        : await bodyWrite('/stance', 'DELETE', { event_id: eventId });
      if (!result.ok && !(stanceType === '' && result.message.startsWith('Not found'))) {
        sayWhy(result);
        return;
      }
      await loadBodyData(annotationSet, { keep: true });
    } finally {
      setBusy(false);
    }
  }, [annotationSet, bodyWrite, loadBodyData, setRefusal, sayWhy]);

  const submitSet = useCallback(async () => {
    if (!annotationSet || !clip) return;
    setBusy(true);
    setRefusal('');
    setNotice('');
    try {
      const response = await send(`${apiBase()}/api/pilot/calibration/annotation-set/submit`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ annotation_set_id: annotationSet.annotation_set_id }),
      });
      if (!response) {
        // Read again, the set says itself which it is: open, or submitted and read-only.
        setConfirmingSubmit(false);
        await notKnown('this set was submitted', clip.calibration_clip_id);
        return;
      }
      if (!response.ok) {
        const refusal = await readRefusal(response);
        // A body-point set refused as incomplete: the route's own list is
        // shown with the refusal (the first few items; the whole list is
        // under Body points), and events and marks are re-read so the panel
        // shows what the server named, not what it showed before a write
        // from another tab or a lost reply.
        if (refusal.missing.length > 0) {
          const shown = refusal.missing.slice(0, 6).map((item) => readableMissingItem(item, events));
          const more = refusal.missing.length - shown.length;
          setRefusal(
            `${refusal.message} Still to mark: ${shown.join('; ')}${more > 0 ? `; and ${more} more` : ''}. The full list is under Body points.`,
          );
          setConfirmingSubmit(false);
          await reloadEvents(clip.calibration_clip_id);
          return;
        }
        setRefusal(refusal.message);
        return;
      }
      const payload = await readAnswer<{ set?: AnnotationSet }>(response);
      if (!payload) {
        setConfirmingSubmit(false);
        await notKnown('this set was submitted', clip.calibration_clip_id);
        return;
      }
      setAnnotationSet(payload.set ?? null);
      setDraft(null);
      setConfirmingSubmit(false);
      setNotice('Submitted. This set is now read-only and cannot be reopened.');
      // The body-points read works on a submitted set; this is the read-only view.
      await loadBodyData(payload.set ?? null);
    } finally {
      setBusy(false);
    }
  }, [annotationSet, clip, events, loadBodyData, notKnown, reloadEvents, setNotice, setRefusal]);

  /**
   * THE SUBMIT GATE, driven by the server's missing list and nothing else.
   *
   * On a body-point set the marks are read again at the moment the coach
   * asks to submit, and the confirmation is offered only when that fresh
   * answer names nothing missing. The page never sums points itself: the
   * list is the submission trigger's own query, read ahead of time
   * (bodyPoints.ts listMissingBodyData), and the trigger stays the authority
   * -- a set that passes here and is refused there shows the route's list.
   *
   * The button is held back only by a list that is CURRENT: a tap folds the
   * server's points into the page without re-reading the list, so after the
   * last tap the list would still name the point just placed. Any mark
   * written since the last read lifts the hold and the press re-reads.
   */
  const requestSubmit = useCallback(async () => {
    if (!annotationSet) return;
    setRefusal('');
    if (!isBodyPointSet) {
      setConfirmingSubmit(true);
      return;
    }
    setBusy(true);
    try {
      // `keep`: a read that fails leaves the marks on screen and the button
      // pressable again, rather than a blank panel and no way out.
      const fresh = await loadBodyData(annotationSet, { keep: true });
      if (!fresh) {
        setRefusal('The body-point marks could not be read just now, so this set was not submitted. Press Submit again.');
        return;
      }
      if (fresh.missing.length > 0) {
        setNotice(`${fresh.missing.length} item${fresh.missing.length === 1 ? ' is' : 's are'} still to mark before this set can be submitted. The list is under Body points.`);
        return;
      }
      setConfirmingSubmit(true);
    } finally {
      setBusy(false);
    }
  }, [annotationSet, isBodyPointSet, loadBodyData, setNotice, setRefusal]);

  /* Whether the Submit button may be pressed on a body-point set: never while
     the marks are unread (nothing to gate on), and not while the last read's
     list is current and non-empty. A list made stale by a mark written since
     is no reason to hold the coach back: the press re-reads. */
  const submitHeld = isBodyPointSet
    && (bodyDataForSet === null || (!bodyDataForSet.marks_changed_since_read && bodyDataForSet.missing.length > 0));

  /* The SAS warning. One timer per minted link, cleared on replacement. */
  useEffect(() => {
    if (!streamUrl) return undefined;
    const timer = setTimeout(() => {
      setStreamNotice(
        'This footage link is about to expire. Playback links last 60 minutes and nothing '
        + 'refreshes them -- load fresh footage to keep working. Your saved events are not affected.',
      );
    }, SAS_WARNING_MS);
    return () => clearTimeout(timer);
  }, [streamUrl]);

  /* On the bench an opened moment comes in over the button that opened it, so the page goes to it, and the keyboard with
     it: for somebody who is still where they pressed. */
  const momentHead = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!newLook || activeMomentId === null || !stayed()) return;
    momentHead.current?.focus({ preventScroll: true });
    bringIntoSight(momentHead.current);
  }, [activeMomentId, newLook, stayed]);

  const selectedClipRow = clips.find((row) => row.calibration_clip_id === clipId) ?? null;

  /* On the bench a word stands where the press it answers was made, or, when that part of the page has gone (a removed
     event, a closed moment, a clip that could not be opened), at the head of the reading, or of the page. */
  const placeOf = ({ at }: Word, worked: boolean): Place => {
    if (!clip) return 'top';
    const id = at.slice(at.indexOf(':') + 1);
    const pointed = bodyDataForSet?.expected_points ?? null;
    if (at === 'clip') return streamUrl ? at : 'pass';
    if (at.startsWith('event:')) return !worked && events.some((row) => row.event_id === id) ? at : 'pass';
    if (at.startsWith('points:')) return pointed && events.some((row) => row.event_id === id) ? at : 'pass';
    if (at.startsWith('moment:') || at.startsWith('row:')) return activeMoment && pointed && id.split('/')[0] === activeMoment.body_moment_id ? at : 'pass';
    // A refusal is about the form that was refused, never about the next one opened in its place.
    if (at.startsWith('form:')) return worked || id === String(formNumber) ? 'form' : 'pass';
    return at;
  };
  const refusedAt = placeOf(refusal, false);
  // What an event's own buttons say when they worked is that it is gone, or changed: it is about the reading, not that row.
  const noticedAt = placeOf(notice, true);
  const said = (...places: Place[]) => {
    const refused = newLook && places.includes(refusedAt) ? refusal.text : '';
    const noticed = newLook && places.includes(noticedAt) ? notice.text : '';
    return refused || noticed ? <Said refusal={refused} notKnown={refusal.notKnown} notice={noticed} stayed={stayed} className={`${s.alarms} ${t.said}`} /> : null;
  };

  return (
    /* The gym-floor shell, not a hand-rolled <main>. It supplies the room --
       ground, lamp and plate layer -- from the `room` prop, which is also what
       buildingMapRooms.test.ts used to read to check this page against its door
       (removed 2026-10-02, OD-2026-10-02-004). A page that painted the room
       classes itself would be a second answer to "what room is this", and
       would add another use of the retired visual vocabulary. */
    /* Two ways in (PUNCH-1 4b; 4b-Q1 A, 7431777214 on #2390). A labelling
       session, which /auth/session refuses, is drawn by LabellingSessionGate
       with the hand-over bar; anything else goes through RoleStandaloneView
       exactly as before. The server checks every request either way. */
    <LabellingSessionGate
      renderLabelling={(mode) => (
        <main data-surface="kiosk" className="min-h-screen bg-[var(--hide-950)] text-[color:var(--bone-200)]">
          {/* A mode started by someone with no labelling PIN has no name to
              show. Labels would go in under an account nobody on screen can
              see, so the bench waits until a labeller is chosen. */}
          {mode.displayName === null ? <ChooseLabellerFirst /> : (
            <>
              <LabellingBar mode={mode} />
              {renderBench(true)}
            </>
          )}
        </main>
      )}
      renderNotLabelling={() => (
        <RoleStandaloneView
          roleLabel="Coach Workspace"
          routeLabel="/teach-shadow/annotation"
          allowedRoles={['coach', 'admin']}
          showShellHeader={false}
        >
          {renderBench(false)}
        </RoleStandaloneView>
      )}
    />
  );

  function renderBench(labelling: boolean) {
    /* The moment that is open and the event being written. On the bench they lie straight under what was seen, over the
       list of all the points, so that their buttons are as near to the clip as they can be. */
    const openMomentPanel = activeMoment && bodyDataForSet?.expected_points ? (
        <BodyPointMomentPanel
          moment={activeMoment}
          actorTrack={actorLabel(events.find((row) => row.event_id === activeMoment.event_id)?.actor_track ?? '')}
          expectedPoints={bodyDataForSet.expected_points}
          activePointCode={canEdit ? pointToPlace : null}
          disabled={!canEdit || busy}
          canUndo={undoStack.length > 0}
          awayFromMoment={!heldOnMoment}
          wear={newLook ? { sheet: `${s.sheet} ${t.moment}`, name: s.name, head: momentHead } : undefined}
          said={(code) => said(code === null ? `moment:${activeMoment.body_moment_id}` : `row:${activeMoment.body_moment_id}/${code}`)}
          onSelectPoint={(code) => { if (!busy) setActivePointCode(code); }}
          onNotVisible={(code) => { from(`row:${activeMoment.body_moment_id}/${code}`); void markPoint(code, { state: 'not_visible' }, true); }}
          onClearPoint={(code) => { from(`row:${activeMoment.body_moment_id}/${code}`); void clearPoint(code, true); }}
          onUndo={() => { from(`moment:${activeMoment.body_moment_id}`); void undoPlacement(); }}
          onSetLeadSide={(value) => { from(`moment:${activeMoment.body_moment_id}`); void relabelMoment('lead_side', value); }}
          onSetGuard={(value) => { from(`moment:${activeMoment.body_moment_id}`); void relabelMoment('guard_type', value); }}
          onGoToMoment={() => holdOnMoment(activeMoment.observation_ms)}
          onClose={() => { void closeMoment(); }}
        />
      ) : null;
    const eventForm = draft && clip && canEdit ? (
        <section data-kept="" {...lay('mat-leather rounded-[var(--r-lg)] p-[var(--s4)]', `${s.sheet} ${t.form}`, true)}>
          <h2 {...lay('t-eyebrow', s.name)}>
            {draft.replacingEventId ? (editsInPlace ? 'Edit event' : 'Replace event') : `New ${label(draft.eventClass)}`}
          </h2>
          {draft.replacingEventId && editsInPlace ? (
            <p className="t-muted mt-[var(--s2)]">
              Saving corrects this event in place: its body marks, and any received-punch link to or
              from it, stay. While it holds marked moments its start, end, contact time and fighter
              cannot change; the server says which, if you try.
            </p>
          ) : draft.replacingEventId ? (
            <p className="t-muted mt-[var(--s2)]">
              Saving writes a replacement and removes the original. Any counter or defends link
              another event pointed at this one is cleared -- re-assert it yourself rather than
              having the platform re-assert it for you.
            </p>
          ) : null}

          <div {...lay('mt-[var(--s3)] grid gap-[var(--s3)] md:grid-cols-2', t.two)}>
            {/* On a body-point set the two fighters are a fixed choice
                (OD-2026-10-08-005 A-Q10a), and each person's actions go
                on their own events (OD-2026-10-03-006); the server refuses
                anything else. Nothing is pre-picked: who the event is
                about is the coach's observation. A 0.1 set keeps the typed
                actor it started with (OD-2026-10-02-008 4A). */}
            {isBodyPointSet ? (
              <>
                <div className="field">
                  <label htmlFor="draft-actor" className="t-label">
                    {draft.eventClass === RECEIVED_PUNCH_EVENT_CLASS ? 'Who was hit' : 'Who did it'}
                  </label>
                  <select
                    id="draft-actor"
                    className="select"
                    value={draft.actorTrack}
                    onChange={(e) => setDraft(withReceiver(draft, e.target.value, events))}
                  >
                    <option value="">Choose&hellip;</option>
                    {FIGHTER_TRACKS.map((track) => (
                      <option key={track} value={track}>{actorLabel(track)}</option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="draft-opponent" className="t-label">
                    {draft.eventClass === RECEIVED_PUNCH_EVENT_CLASS ? 'Hit by (optional)' : 'Against (optional)'}
                  </label>
                  <select
                    id="draft-opponent"
                    className="select"
                    value={draft.opponentTrack}
                    onChange={(e) => setDraft({ ...draft, opponentTrack: e.target.value })}
                  >
                    <option value="">Nobody</option>
                    {FIGHTER_TRACKS.map((track) => (
                      <option key={track} value={track}>{actorLabel(track)}</option>
                    ))}
                  </select>
                </div>
              </>
            ) : (
              <>
                <div className="field">
                  <label htmlFor="draft-actor" className="t-label">Actor (which fighter)</label>
                  <input
                    id="draft-actor"
                    className="input"
                    value={draft.actorTrack}
                    onChange={(e) => setDraft({ ...draft, actorTrack: e.target.value })}
                  />
                </div>
                <div className="field">
                  <label htmlFor="draft-opponent" className="t-label">Opponent (optional)</label>
                  <input
                    id="draft-opponent"
                    className="input"
                    value={draft.opponentTrack}
                    onChange={(e) => setDraft({ ...draft, opponentTrack: e.target.value })}
                  />
                </div>
              </>
            )}

            <div {...lay('field', `field ${t.timed}`)}>
              <label htmlFor="draft-start" className="t-label">Start (ms, video time)</label>
              <input
                id="draft-start"
                className="input"
                inputMode="numeric"
                value={String(draft.startMs)}
                onChange={(e) => setDraft({
                  ...draft,
                  startMs: clampMsToClip(Number(e.target.value), clip.start_ms, clip.end_ms),
                })}
              />
              <button
                type="button"
                className="btn btn--ghost mt-[var(--s2)]"
                onClick={() => setDraft({
                  ...draft,
                  startMs: clampMsToClip(currentMs, clip.start_ms, clip.end_ms),
                })}
              >
                Mark start at playhead
              </button>
            </div>

            <div {...lay('field', `field ${t.timed}`)}>
              <label htmlFor="draft-end" className="t-label">End (ms, video time)</label>
              <input
                id="draft-end"
                className="input"
                inputMode="numeric"
                value={String(draft.endMs)}
                onChange={(e) => setDraft({
                  ...draft,
                  endMs: clampMsToClip(Number(e.target.value), clip.start_ms, clip.end_ms),
                })}
              />
              <button
                type="button"
                className="btn btn--ghost mt-[var(--s2)]"
                onClick={() => setDraft({
                  ...draft,
                  endMs: clampMsToClip(currentMs, clip.start_ms, clip.end_ms),
                })}
              >
                Mark end at playhead
              </button>
            </div>

            {draft.eventClass === RECEIVED_PUNCH_EVENT_CLASS ? (
              <>
                <div className="field">
                  <label htmlFor="draft-received-from" className="t-label">From which punch (optional)</label>
                  <select
                    id="draft-received-from"
                    className="select"
                    value={draft.receivedFromEventId}
                    onChange={(e) => setDraft(withReceivedFrom(draft, e.target.value, events))}
                  >
                    <option value="">not linked (that punch is not labelled)</option>
                    {linkablePunches(draft, events).map((row) => (
                      <option key={row.event_id} value={row.event_id}>
                        {`${actorLabel(row.actor_track)}'s ${label(row.punch_type ?? 'punch')} at ${formatMediaOffset(row.start_ms)}`}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="draft-contact-result" className="t-label">Contact result</label>
                  <select
                    id="draft-contact-result"
                    className="select"
                    value={draft.contactResult}
                    onChange={(e) => setDraft({ ...draft, contactResult: e.target.value })}
                  >
                    <option value="">{CHOOSE}</option>
                    {RECEIVED_CONTACT_RESULTS.map((value) => (
                      <option key={value} value={value}>{label(value)}</option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="draft-contact-zone" className="t-label">Contact zone (where it landed on them)</label>
                  <select
                    id="draft-contact-zone"
                    className="select"
                    value={draft.contactZone}
                    onChange={(e) => setDraft({ ...draft, contactZone: e.target.value })}
                  >
                    <option value="">{CHOOSE}</option>
                    {RECEIVED_CONTACT_ZONES.map((value) => (
                      <option key={value} value={value}>{label(value)}</option>
                    ))}
                  </select>
                  <p className="t-muted mt-[var(--s2)]" data-testid="received-zone-help">
                    Every head contact counts, blocked ones too: a punch driven through the guard into the head
                    is guard contact, zone head. Unknown means you saw it land but not where. The back of the
                    head has no zone of its own; use non target.
                  </p>
                </div>
              </>
            ) : draft.eventClass === 'punch' ? (
              <>
                <div className="field">
                  <label htmlFor="draft-punch-type" className="t-label">Punch type</label>
                  <select
                    id="draft-punch-type"
                    className="select"
                    value={draft.punchType}
                    onChange={(e) => setDraft({ ...draft, punchType: e.target.value })}
                  >
                    <option value="">{CHOOSE}</option>
                    {PUNCH_TYPES.map((value) => (
                      <option key={value} value={value}>{label(value)}</option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="draft-physical-hand" className="t-label">Physical hand</label>
                  <select
                    id="draft-physical-hand"
                    className="select"
                    value={draft.physicalHand}
                    onChange={(e) => setDraft({ ...draft, physicalHand: e.target.value })}
                  >
                    <option value="">{CHOOSE}</option>
                    {PHYSICAL_HANDS.map((value) => (
                      <option key={value} value={value}>{label(value)}</option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="draft-hand-role" className="t-label">Hand role</label>
                  <select
                    id="draft-hand-role"
                    className="select"
                    value={draft.handRole}
                    onChange={(e) => setDraft({ ...draft, handRole: e.target.value })}
                  >
                    <option value="">{CHOOSE}</option>
                    {HAND_ROLES.map((value) => (
                      <option key={value} value={value}>{label(value)}</option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="draft-target-zone" className="t-label">Target zone (aimed at)</label>
                  <select
                    id="draft-target-zone"
                    className="select"
                    value={draft.targetZone}
                    onChange={(e) => setDraft({ ...draft, targetZone: e.target.value })}
                  >
                    <option value="">{CHOOSE}</option>
                    {TARGET_ZONES.map((value) => (
                      <option key={value} value={value}>{label(value)}</option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="draft-contact-result" className="t-label">Contact result</label>
                  <select
                    id="draft-contact-result"
                    className="select"
                    value={draft.contactResult}
                    onChange={(e) => setDraft({ ...draft, contactResult: e.target.value })}
                  >
                    <option value="">{CHOOSE}</option>
                    {CONTACT_RESULTS.map((value) => (
                      <option key={value} value={value}>{label(value)}</option>
                    ))}
                  </select>
                </div>
              </>
            ) : (
              <div className="field">
                <label htmlFor="draft-defense-type" className="t-label">Defense type</label>
                <select
                  id="draft-defense-type"
                  className="select"
                  value={draft.defenseType}
                  onChange={(e) => setDraft({ ...draft, defenseType: e.target.value })}
                >
                  <option value="">{CHOOSE}</option>
                  {DEFENSE_TYPES.map((value) => (
                    <option key={value} value={value}>{label(value)}</option>
                  ))}
                </select>
              </div>
            )}

            {/* NEVER BEHIND PROGRESSIVE DISCLOSURE. visibility is a
                property of the footage and certainty a property of the
                annotator; between them they are what makes a disagreement
                interpretable rather than just a number. Both are required
                on every event, and both start unset. */}
            <div className="field">
              <label htmlFor="draft-visibility" className="t-label">Visibility (of the footage)</label>
              <select
                id="draft-visibility"
                className="select"
                value={draft.visibility}
                onChange={(e) => setDraft({ ...draft, visibility: e.target.value })}
              >
                <option value="">{CHOOSE}</option>
                {VISIBILITIES.map((value) => (
                  <option key={value} value={value}>{label(value)}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="draft-certainty" className="t-label">Certainty (yours)</label>
              <select
                id="draft-certainty"
                className="select"
                value={draft.certainty}
                onChange={(e) => setDraft({ ...draft, certainty: e.target.value })}
              >
                <option value="">{CHOOSE}</option>
                {ANNOTATION_CERTAINTIES.map((value) => (
                  <option key={value} value={value}>{label(value)}</option>
                ))}
              </select>
            </div>
          </div>

          {/* ON A BODY-POINT SET the contact time is not optional detail:
              a punch that made contact is marked AT contact
              (OD-2026-10-02-011 3a), so the database requires contact_ms
              on a contact result and the field is asked in the open. */}
          {isBodyPointSet && draft.eventClass !== 'defense' ? (
            <div {...lay('field mt-[var(--s3)] md:max-w-[50%]', `field ${t.timed} ${t.landed}`)}>
              <label htmlFor="draft-contact-ms" className="t-label">
                {draft.eventClass === RECEIVED_PUNCH_EVENT_CLASS
                  ? 'Contact (ms, video time) — required: when it landed'
                  : 'Contact (ms, video time) — required for any result except no contact and uncertain contact, and must be empty for those'}
              </label>
              <input
                id="draft-contact-ms"
                className="input"
                inputMode="numeric"
                value={draft.contactMs}
                onChange={(e) => setDraft({ ...draft, contactMs: e.target.value })}
              />
              <button
                type="button"
                className="btn btn--ghost mt-[var(--s2)]"
                onClick={() => setDraft({
                  ...draft,
                  // Inside the EVENT, not just the clip: the server
                  // refuses a contact time outside the event's span.
                  contactMs: String(clampMsToClip(currentMs, draft.startMs, draft.endMs)),
                })}
              >
                Mark contact at playhead
              </button>
            </div>
          ) : null}

          {draft.eventClass === RECEIVED_PUNCH_EVENT_CLASS ? null : (
          <details {...lay('mt-[var(--s3)]', t.more)}>
            <summary className="t-label">Optional detail</summary>
            <div {...lay('mt-[var(--s3)] grid gap-[var(--s3)] md:grid-cols-2', t.two)}>
              {/* Stance and peak are 0.1's. On a body-point set the lead
                  side is recorded at each marked moment instead, and
                  there is no peak (OD-2026-10-02-008 3A); the database
                  refuses either on such a set, so neither is asked. */}
              {!isBodyPointSet ? (
                <div className="field">
                  <label htmlFor="draft-stance" className="t-label">Stance</label>
                  <select
                    id="draft-stance"
                    className="select"
                    value={draft.stance}
                    onChange={(e) => setDraft({ ...draft, stance: e.target.value })}
                  >
                    <option value="">{CHOOSE}</option>
                    {STANCES.map((value) => (
                      <option key={value} value={value}>{label(value)}</option>
                    ))}
                  </select>
                </div>
              ) : null}

              {draft.eventClass === 'punch' ? (
                <>
                  {!isBodyPointSet ? (
                    <>
                      <div className="field">
                        <label htmlFor="draft-contact-ms" className="t-label">Contact (ms, video time)</label>
                        <input
                          id="draft-contact-ms"
                          className="input"
                          inputMode="numeric"
                          value={draft.contactMs}
                          onChange={(e) => setDraft({ ...draft, contactMs: e.target.value })}
                        />
                      </div>
                      <div className="field">
                        <label htmlFor="draft-peak-ms" className="t-label">Peak (ms, video time)</label>
                        <input
                          id="draft-peak-ms"
                          className="input"
                          inputMode="numeric"
                          value={draft.peakMs}
                          onChange={(e) => setDraft({ ...draft, peakMs: e.target.value })}
                        />
                      </div>
                    </>
                  ) : null}
                  <div className="field">
                    <label htmlFor="draft-contact-zone" className="t-label">Contact zone (what it reached)</label>
                    <select
                      id="draft-contact-zone"
                      className="select"
                      value={draft.contactZone}
                      onChange={(e) => setDraft({ ...draft, contactZone: e.target.value })}
                    >
                      <option value="">{CHOOSE}</option>
                      {CONTACT_ZONES.map((value) => (
                        <option key={value} value={value}>{label(value)}</option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="draft-combination" className="t-label">Combination group</label>
                    <input
                      id="draft-combination"
                      className="input"
                      value={draft.combinationGroup}
                      onChange={(e) => setDraft({ ...draft, combinationGroup: e.target.value })}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="draft-sequence" className="t-label">Position in the combination</label>
                    <input
                      id="draft-sequence"
                      className="input"
                      inputMode="numeric"
                      value={draft.sequenceOrder}
                      onChange={(e) => setDraft({ ...draft, sequenceOrder: e.target.value })}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="draft-counter" className="t-label">Counter against</label>
                    <select
                      id="draft-counter"
                      className="select"
                      value={draft.counterAgainstEventId}
                      onChange={(e) => setDraft({ ...draft, counterAgainstEventId: e.target.value })}
                    >
                      <option value="">not a counter</option>
                      {events
                        .filter((row) => row.event_id !== draft.replacingEventId && row.event_class !== RECEIVED_PUNCH_EVENT_CLASS)
                        .map((row) => (
                          <option key={row.event_id} value={row.event_id}>
                            {label(row.event_class)} at {formatMediaOffset(row.start_ms)}
                          </option>
                        ))}
                    </select>
                  </div>
                </>
              ) : (
                <div className="field">
                  <label htmlFor="draft-defends" className="t-label">Defends against</label>
                  <select
                    id="draft-defends"
                    className="select"
                    value={draft.defendsAgainstEventId}
                    onChange={(e) => setDraft({ ...draft, defendsAgainstEventId: e.target.value })}
                  >
                    <option value="">not tied to one punch</option>
                    {events
                      .filter((row) => row.event_class === 'punch' && row.event_id !== draft.replacingEventId)
                      .map((row) => (
                        <option key={row.event_id} value={row.event_id}>
                          punch at {formatMediaOffset(row.start_ms)}
                        </option>
                      ))}
                  </select>
                </div>
              )}
            </div>
          </details>
          )}

          <div {...lay('mt-[var(--s4)] flex gap-[var(--s2)]', s.presses)}>
            <button type="button" className="btn" disabled={busy} onClick={() => { from(`form:${formNumber}`); void saveDraft(); }}>
              {draft.replacingEventId ? (editsInPlace ? 'Save changes' : 'Save replacement') : 'Save event'}
            </button>
            <button type="button" className="btn btn--ghost" onClick={() => setDraft(null)}>
              Cancel
            </button>
          </div>
        </section>
      ) : null;
    return (
      <div ref={setBench} {...lay('mx-auto w-full max-w-5xl space-y-[var(--s5)] p-[var(--s5)]', `${s.room} ${t.marking}`)}>
          <header {...lay(undefined, s.bench)}>
            <Laid on={newLook}>
            <p {...lay('t-eyebrow', s.eyebrow)}>Teach Shadow</p>
            <Pulled on={newLook}>
            <h1 {...lay('t-command mt-[var(--s3)]', undefined)} style={{ fontSize: newLook ? 'clamp(26px, 8vw, 54px)' : 'var(--t-xl)' }}>
              Clip Annotation
            </h1>
            </Pulled>
            {/* The other Teach Shadow pages refuse a labelling session, so
                their doors are not drawn for one. */}
            {labelling ? null : <ClusterNav cluster="teach-shadow" />}
            </Laid>
            <Laid on={newLook} className={s.told}>
            <p {...lay('t-body mt-[var(--s3)] text-[color:var(--bone-300)]', undefined)}>
              Watch the clip and label what you saw, from the fixed vocabulary. Two coaches label
              the same clip separately, and neither sees the other&apos;s answers -- the point is to
              measure where trained people disagree, not to grade a boxer. Nothing recorded here
              scores an athlete or changes their record. Every timestamp is milliseconds; this
              platform stores no frame rate, so nothing here is frame-accurate and no control
              claims to be.
            </p>
            {labelling ? null : (
              <p className="t-muted mt-[var(--s3)]">
                <Link href="/coach/video-analysis" className="btn btn--ghost">Coach video console</Link>
              </p>
            )}
            </Laid>
          </header>

          {said('top')}
          {!newLook && refusal.text ? (
            <div className="alert alert--warning" role="alert">
              <div className="alert-body">
                <p className="alert-title">{refusal.notKnown ? 'Attention' : 'Refused'}</p>
                <p className="t-body">{refusal.text}</p>
              </div>
            </div>
          ) : null}

          {!newLook && notice.text ? (
            <div className="alert alert--info" role="status">
              <div className="alert-body">
                <p className="t-body">{notice.text}</p>
              </div>
            </div>
          ) : null}

          <section {...lay('mat-leather rounded-[var(--r-lg)] p-[var(--s4)]', `${s.carton} ${t.carton}`, true)}>
            <h2 {...lay('t-eyebrow', s.name)}>Study and clip</h2>
            <div {...lay('mt-[var(--s3)] grid gap-[var(--s3)] md:grid-cols-2', t.two)}>
              <div className="field">
                <label htmlFor="calibration-project" className="t-label">Calibration project</label>
                <select
                  id="calibration-project"
                  className="select"
                  value={projectId}
                  disabled={busy}
                  onChange={(e) => {
                    const next = e.target.value;
                    from('top');
                    leaveClip();
                    setProjectId(next);
                    setClip(null);
                    setAnnotationSet(null);
                    setEvents([]);
                    void loadClips(next);
                  }}
                >
                  <option value="">{CHOOSE}</option>
                  {projects.map((row) => (
                    <option key={row.calibration_project_id} value={row.calibration_project_id}>
                      {row.name} ({label(row.status)})
                    </option>
                  ))}
                </select>
              </div>

              <div className="field">
                <label htmlFor="calibration-clip" className="t-label">Clip</label>
                <select
                  id="calibration-clip"
                  className="select"
                  value={clipId}
                  disabled={busy || clips.length === 0}
                  onChange={(e) => {
                    const next = e.target.value;
                    from('top');
                    setClipId(next);
                    void loadWorkspace(next);
                  }}
                >
                  <option value="">{CHOOSE}</option>
                  {clips.map((row) => (
                    <option
                      key={row.calibration_clip_id}
                      value={row.calibration_clip_id}
                      disabled={row.playable === false}
                    >
                      {row.clip_code} · {label(row.primary_sampling_reason)} ·{' '}
                      {formatDurationMs(row.end_ms - row.start_ms)}
                      {row.playable === false ? ' · footage unavailable' : ''}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* What to do first when a picker is empty (lane AS-11, app
                scrub CS-19; the words approved as written, Q9 = A). A read
                that was refused is already the alert above; one that failed
                or never finished is not read as "no study". */}
            {projectsRead === 'loaded' && projects.length === 0 ? (
              <p className="t-muted mt-[var(--s3)]">
                No study yet. Studies are made on{' '}
                {/* Cut Study Clips refuses a labelling session: named, not linked. */}
                {labelling ? 'Cut Study Clips' : <Link href="/teach-shadow/cut" className="underline">Cut Study Clips</Link>}.
              </p>
            ) : null}
            {projectsRead === 'unread' ? (
              <p role="alert" {...lay('t-body mt-[var(--s3)] text-[color:var(--restricted-ink)]', s.refused)}>
                The studies could not be read. Reload and try again.
              </p>
            ) : null}
            {projectId && clipsRead === 'loaded' && clips.length === 0 ? (
              <p className="t-muted mt-[var(--s3)]">
                This study has no clips yet. Clips are cut on Cut Study Clips.
              </p>
            ) : null}

            {selectedClipRow?.playable === false ? (
              <p className="t-muted mt-[var(--s3)]">
                This clip&apos;s footage is not available for annotation right now. That check runs
                again on every read and every save, so a clip can become unavailable mid-study.
              </p>
            ) : null}

            {project ? (
              <p className="t-data mt-[var(--s3)]">
                Vocabulary {project.ontology_version} · study status {label(project.status)}
              </p>
            ) : null}
          </section>

          {clip ? (
            <section {...lay('frame', t.bed)}>
              <div className="rivet rivet--tl" />
              <div className="rivet rivet--tr" />
              <div className="rivet rivet--bl" />
              <div className="rivet rivet--br" />
              <div {...lay('frame-in mat-leather p-[var(--s4)]', undefined)}>
                <div {...lay('flex flex-wrap items-center justify-between gap-[var(--s3)]', t.head)}>
                  <h2 {...lay('t-eyebrow', s.name)}>
                    Clip {clip.clip_code} · {formatMediaOffset(clip.start_ms)} to{' '}
                    {formatMediaOffset(clip.end_ms)}
                  </h2>
                  {annotationSet ? (
                    <span className={canEdit ? 'badge badge--monitor' : 'badge badge--cleared'}>
                      {passNumber !== null && passNumber > 1 ? `Pass ${passNumber} · ` : ''}
                      {canEdit ? 'In progress' : 'Submitted · read-only'}
                    </span>
                  ) : null}
                </div>

                {streamNotice ? (
                  <div className="alert alert--warning mt-[var(--s3)]" role="alert">
                    <div className="alert-body">
                      <p className="t-body">{streamNotice}</p>
                      <button
                        type="button"
                        className="btn btn--ghost mt-[var(--s2)]"
                        onClick={() => { void loadStream(clip.video_session_id); }}
                      >
                        Load fresh footage
                      </button>
                    </div>
                  </div>
                ) : null}

                {streamUrl ? (
                  /* The wrapper is the tap layer's frame: it hugs the video
                     (inline-block, no margin of its own) so the overlay's
                     picture offsets are measured from the video's own box. */
                  <div {...lay('relative mt-[var(--s3)] inline-block w-full', t.picture, true)}>
                    <video
                      ref={videoRef}
                      data-testid="calibration-player"
                      {...lay('block w-full max-h-[440px] rounded-[var(--r-sm)] bg-[var(--hide-950)]', undefined)}
                      src={streamUrl}
                      preload="metadata"
                      onLoadedMetadata={() => seekTo(clip.start_ms)}
                      onTimeUpdate={handleTimeUpdate}
                      onPlay={() => setPlaying(true)}
                      onPause={() => setPlaying(false)}
                      onError={() => setStreamNotice(
                        'The footage stopped loading. Playback links last 60 minutes and this '
                        + 'platform does not refresh them, so an expired link is the usual reason. '
                        + 'Load fresh footage to carry on -- your saved events are not affected.',
                      )}
                    >
                      <track kind="captions" />
                    </video>
                    {activeMoment && bodyDataForSet?.expected_points ? (
                      <BodyPointCanvas
                        videoRef={videoRef}
                        bindKey={streamUrl}
                        points={activeMoment.points}
                        edges={skeletonEdges}
                        activePointCode={canEdit ? pointToPlace : null}
                        disabled={!canEdit || busy || !heldOnMoment}
                        onPlace={(at) => {
                          from('clip');
                          if (pointToPlace) void markPoint(pointToPlace, { state: 'placed', ...at }, true);
                        }}
                        onTapOutsidePicture={() => { from('clip'); setNotice('That tap was outside the picture. Nothing was placed.'); }}
                      />
                    ) : null}
                  </div>
                ) : null}
                {said('clip')}

                <p {...lay('t-data mt-[var(--s3)]', t.playhead)} data-testid="playhead">
                  Playhead {formatMediaOffset(currentMs)} (video time) ·{' '}
                  {formatMediaOffset(currentMs - clip.start_ms)} into the clip
                </p>

                <div {...lay('mt-[var(--s3)] flex flex-wrap gap-[var(--s2)]', t.deck)}>
                  <button type="button" className="btn" onClick={togglePlay}>
                    {playing ? 'Pause' : 'Play'}
                  </button>
                  <button type="button" className="btn btn--ghost" onClick={() => seekTo(clip.start_ms)}>
                    Clip start
                  </button>
                  <button type="button" className="btn btn--ghost" onClick={() => seekTo(currentMs - STEP_MS.large)}>
                    -{STEP_MS.large}ms
                  </button>
                  <button type="button" className="btn btn--ghost" onClick={() => seekTo(currentMs - STEP_MS.small)}>
                    -{STEP_MS.small}ms
                  </button>
                  <button type="button" className="btn btn--ghost" onClick={() => seekTo(currentMs - STEP_MS.fine)}>
                    -{STEP_MS.fine}ms
                  </button>
                  <button type="button" className="btn btn--ghost" onClick={() => seekTo(currentMs + STEP_MS.fine)}>
                    +{STEP_MS.fine}ms
                  </button>
                  <button type="button" className="btn btn--ghost" onClick={() => seekTo(currentMs + STEP_MS.small)}>
                    +{STEP_MS.small}ms
                  </button>
                  <button type="button" className="btn btn--ghost" onClick={() => seekTo(currentMs + STEP_MS.large)}>
                    +{STEP_MS.large}ms
                  </button>
                </div>

                <Laid on={newLook} className={t.wind}>
                <div {...lay('field mt-[var(--s3)]', undefined)}>
                  <label htmlFor="clip-scrub" className="t-label">Seek within the clip</label>
                  <input
                    id="clip-scrub"
                    type="range"
                    className="range--kiosk"
                    min={clip.start_ms}
                    max={clip.end_ms}
                    step={10}
                    value={currentMs}
                    onChange={(e) => seekTo(Number(e.target.value))}
                  />
                </div>

                <div {...lay('field mt-[var(--s3)] max-w-[220px]', undefined)}>
                  <label htmlFor="playback-rate" className="t-label">Playback speed</label>
                  <select
                    id="playback-rate"
                    className="select"
                    value={String(rate)}
                    onChange={(e) => applyRate(Number(e.target.value))}
                  >
                    {PLAYBACK_RATES.map((value) => (
                      <option key={value} value={String(value)}>{value}x</option>
                    ))}
                  </select>
                </div>
                </Laid>
              </div>
            </section>
          ) : null}

          {said('pass')}
          {clip && !annotationSet ? (
            <section {...lay('mat-leather rounded-[var(--r-lg)] p-[var(--s4)]', s.sheet, true)}>
              <h2 {...lay('t-eyebrow', s.name)}>Your pass</h2>
              <p {...lay('t-body mt-[var(--s3)] text-[color:var(--bone-300)]', undefined)}>
                You have not opened a set for this clip. Opening one records that this reading is
                yours; it is not visible to the other annotator, and it can be submitted only once.
              </p>
              <button type="button" className="btn mt-[var(--s3)]" disabled={busy} onClick={() => { from('pass'); void startSet(); }}>
                Open my annotation set
              </button>
            </section>
          ) : null}

          {annotationSet ? (
            <section {...lay('mat-leather rounded-[var(--r-lg)] p-[var(--s4)]', `${s.sheet} ${t.near}`, true)}>
              <div {...lay('flex flex-wrap items-center justify-between gap-[var(--s3)]', t.head)}>
                <h2 {...lay('t-eyebrow', s.name)}>What you saw ({events.length})</h2>
                {canEdit ? (
                  <div {...lay('flex gap-[var(--s2)]', t.presses)}>
                    <button
                      type="button"
                      className="btn"
                      disabled={busy}
                      onClick={() => clip && openForm(blankDraft('punch', currentMs, clip))}
                    >
                      Add punch
                    </button>
                    <button
                      type="button"
                      className="btn"
                      disabled={busy}
                      onClick={() => clip && openForm(blankDraft('defense', currentMs, clip))}
                    >
                      Add defense
                    </button>
                    {isReceivedSet ? (
                      <button
                        type="button"
                        className="btn"
                        disabled={busy}
                        onClick={() => clip && openForm(blankDraft(RECEIVED_PUNCH_EVENT_CLASS, currentMs, clip))}
                      >
                        Add received punch
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </div>

              {!canEdit ? (
                <p {...lay('t-body mt-[var(--s3)] text-[color:var(--bone-300)]', undefined)}>
                  This set was submitted{annotationSet.submitted_at ? '' : ''} and is read-only. It
                  cannot be reopened, here or anywhere else -- a pass that could be revised after
                  seeing the other annotator&apos;s work would not be an independent reading.
                </p>
              ) : null}
              {annotationSet.status === 'submitted' && passNumber !== null ? (
                project && project.ontology_version !== annotationSet.ontology_version ? (
                  // The route refuses this re-mark (annotation-set/route.ts); say so before a press.
                  <p className="t-muted mt-[var(--s3)]">
                    This pass was labelled under {annotationSet.ontology_version} and the project is now
                    stamped {project.ontology_version}, so it cannot be re-marked.
                  </p>
                ) : (
                  <RemarkStart passNumber={passNumber} busy={busy} onRemark={() => { from('pass'); void remarkSet(); }} />
                )
              ) : null}

              {events.length === 0 ? (
                <p className="t-muted mt-[var(--s3)]">
                  No events recorded yet. An empty set is a real reading -- &quot;I watched this and
                  saw nothing to label&quot; -- and may be submitted as one.
                </p>
              ) : (
                <ul {...lay('mt-[var(--s3)] space-y-[var(--s2)]', t.marks)}>
                  {events.map((event) => (
                    <li
                      key={event.event_id}
                      data-testid="annotation-event"
                      {...lay('rounded-[var(--r-sm)] border border-[color:rgba(255,255,255,.12)] p-[var(--s3)]', t.mark)}
                    >
                      <p {...lay('t-data', t.what)}>
                        {label(event.event_class)} · {formatMediaOffset(event.start_ms)} to{' '}
                        {formatMediaOffset(event.end_ms)} · {actorLabel(event.actor_track)}
                      </p>
                      <p {...lay('t-body mt-[var(--s2)]', t.seen)}>{describeEvent(event)}</p>
                      {event.event_class === RECEIVED_PUNCH_EVENT_CLASS ? (
                        <p className="t-muted mt-[var(--s2)]">{receivedFromText(event, events)}</p>
                      ) : null}
                      <p className="t-muted mt-[var(--s2)]">
                        visibility {label(event.visibility)} · certainty {label(event.certainty)}
                      </p>
                      {canEdit ? (() => {
                        const marks = marksOnEvent(event.event_id);
                        // Unread marks (a failed read, or one in flight) are
                        // not zero marks: Edit and Delete wait for the read.
                        const marksUnread = isBodyPointSet && marks === null;
                        const holdsMarks = marks !== null && (marks.moments > 0 || marks.stance);
                        // F6 (OD-2026-12-02-015 item 8; FIX-CAL-Q1 A): a received
                        // punch that names this one loses its link when this goes
                        // (the key clears it). The confirm says so; it blocks
                        // nothing, and the received punch itself stays.
                        const namedByReceived = events.some((row) => row.event_class === RECEIVED_PUNCH_EVENT_CLASS
                          && row.received_from_event_id === event.event_id);
                        // Drawn only while it still has something true to say: a
                        // confirm left open after its marks were removed, or after
                        // the received punch naming this one went, closes rather
                        // than name a mark or a link that is not there.
                        const confirming = confirmingEventAction?.eventId === event.event_id
                          && (holdsMarks || namedByReceived)
                          ? confirmingEventAction
                          : null;
                        return (
                          <>
                            <div {...lay('mt-[var(--s2)] flex gap-[var(--s2)]', t.does)}>
                              <button
                                type="button"
                                className="btn btn--ghost"
                                disabled={busy || marksUnread}
                                onClick={() => {
                                  openForm(draftFromEvent(event));
                                }}
                              >
                                Edit
                              </button>
                              <button
                                type="button"
                                className="btn btn--ghost"
                                disabled={busy || marksUnread}
                                onClick={() => {
                                  if (holdsMarks || namedByReceived) setConfirmingEventAction({ eventId: event.event_id, action: 'delete' });
                                  else { from(`event:${event.event_id}`); void removeEvent(event.event_id); }
                                }}
                              >
                                Delete
                              </button>
                            </div>
                            {confirming ? (
                              /* THE WARNING BEFORE A DELETE WIPES THE MARKS OR
                                 UNLINKS A RECEIVED PUNCH. The body-point tables
                                 cascade from the event, so every moment, point
                                 and stance type on it goes too; an edit is in
                                 place and keeps them. A received punch naming
                                 it stays, with its link cleared. The text names
                                 only what this delete actually does. */
                              <div className="alert alert--warning mt-[var(--s2)]" role="alertdialog" data-testid="event-marks-warning">
                                <div className="alert-body">
                                  <p className="alert-title">
                                    {holdsMarks
                                      ? `This ${label(event.event_class)} holds body-point marks`
                                      : `This ${label(event.event_class)} is linked to a received punch`}
                                  </p>
                                  <p className="t-body">
                                    {holdsMarks ? (
                                      <>
                                        {marks?.points ?? 0} point{marks?.points === 1 ? '' : 's'} on {marks?.moments ?? 0} moment{marks?.moments === 1 ? '' : 's'}
                                        {marks?.stance ? ', and its stance type' : ''}.{' '}
                                        Deleting the event removes all of them.
                                      </>
                                    ) : null}
                                    {holdsMarks && namedByReceived ? ' ' : null}
                                    {namedByReceived ? 'The received punch linked to it stays, and will show as not linked.' : null}
                                  </p>
                                  <div className="mt-[var(--s2)] flex flex-wrap gap-[var(--s2)]">
                                    <button
                                      type="button"
                                      className="btn"
                                      disabled={busy}
                                      onClick={() => {
                                        setConfirmingEventAction(null);
                                        from(`event:${event.event_id}`);
                                        void removeEvent(event.event_id);
                                      }}
                                    >
                                      Delete it anyway
                                    </button>
                                    <button type="button" className="btn btn--ghost" onClick={() => setConfirmingEventAction(null)}>
                                      {holdsMarks ? 'Keep the marks' : `Keep this ${label(event.event_class)}`}
                                    </button>
                                  </div>
                                </div>
                              </div>
                            ) : null}
                          </>
                        );
                      })() : null}
                      {said(`event:${event.event_id}`)}
                    </li>
                  ))}
                </ul>
              )}

              {isReceivedSet ? <ReceivedTally events={events} /> : null}
            </section>
          ) : null}
          {newLook ? openMomentPanel : null}
          {newLook ? eventForm : null}
          {said('form')}

          {annotationSet && bodyNotice ? (
            <div {...lay('alert alert--warning', `alert alert--warning ${s.alarm}`)} role="alert">
              <div className="alert-body">
                <p className="alert-title">Body points could not be read</p>
                <p className="t-body">{bodyNotice}</p>
              </div>
            </div>
          ) : null}

          {bodyDataForSet ? (
            <BodyPointProgress
              events={events}
              expectedPoints={bodyDataForSet.expected_points}
              moments={bodyDataForSet.moments}
              stanceLabels={bodyDataForSet.stance_labels}
              missing={bodyDataForSet.missing}
              wear={newLook ? { sheet: `${s.sheet} ${t.points}`, name: s.name, box: pointsList } : undefined}
              said={(eventId) => said(`points:${eventId}`)}
              controls={canEdit ? {
                busy,
                activeMomentId,
                onOpenMoment: (event, slot) => {
                  const row = events.find((e) => e.event_id === event.event_id);
                  from(`points:${event.event_id}`);
                  if (row) void openMoment(row, slot);
                },
                onSelectMoment: (momentId) => {
                  const moment = bodyDataForSet.moments.find((row) => row.body_moment_id === momentId);
                  if (moment) from(`points:${moment.event_id}`);
                  if (moment) void selectMoment(moment);
                },
                onRemoveMoment: (momentId) => {
                  from(`points:${bodyDataForSet.moments.find((row) => row.body_moment_id === momentId)?.event_id ?? ''}`);
                  void removeMoment(momentId);
                },
                onSetStance: (eventId, stanceType) => { from(`points:${eventId}`); void setStanceType(eventId, stanceType); },
              } : undefined}
            />
          ) : null}

          {newLook ? null : openMomentPanel}

          {newLook ? null : eventForm}

          {annotationSet && canEdit ? (
            <section {...lay('mat-leather rounded-[var(--r-lg)] p-[var(--s4)]', s.sheet, true)}>
              <h2 {...lay('t-eyebrow', s.name)}>Submit</h2>
              <p {...lay('t-body mt-[var(--s3)] text-[color:var(--bone-300)]', undefined)}>
                Submitting closes this pass for good. You will not be able to add, change or remove
                an event afterwards, and there is no un-submit anywhere in the platform.
                {isBodyPointSet
                  ? ' A body-point set is submitted only when every moment, point, lead side, guard and stance type is marked; the marks are checked again when you press Submit.'
                  : ''}
              </p>
              {isBodyPointSet && bodyDataForSet && !bodyDataForSet.marks_changed_since_read && bodyDataForSet.missing.length > 0 ? (
                <p className="t-data mt-[var(--s3)]" data-testid="submit-gate">
                  {bodyDataForSet.missing.length} item{bodyDataForSet.missing.length === 1 ? '' : 's'} still to mark · listed under Body points
                </p>
              ) : null}
              {confirmingSubmit && !submitHeld ? (
                <div {...lay('mt-[var(--s3)] flex flex-wrap gap-[var(--s2)]', s.presses)}>
                  <button type="button" className="btn" disabled={busy} onClick={() => { from('seal'); void submitSet(); }}>
                    Yes, submit {events.length} event{events.length === 1 ? '' : 's'} and lock this set
                  </button>
                  <button type="button" className="btn btn--ghost" onClick={() => setConfirmingSubmit(false)}>
                    Keep working
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="btn mt-[var(--s3)]"
                  disabled={submitHeld || (isBodyPointSet && busy)}
                  onClick={() => { from('seal'); void requestSubmit(); }}
                >
                  Submit annotation set
                </button>
              )}
            </section>
          ) : null}
          {said('seal')}
      </div>
    );
  }
}

/** Labelling mode with nobody chosen yet: the way to the hand-over screen, and no bench. */
function ChooseLabellerFirst() {
  const { newLook, lay, sized } = useBench('teachShadow');
  return (
    <div {...lay('mx-auto w-full max-w-3xl px-[var(--s5)] py-[var(--s6)]', `${s.room} ${s.narrow}`)}>
      <Laid on={newLook} className={s.sheet} paper>
      <h1 {...lay('t-command', undefined)} style={sized('var(--t-xl)')}>Choose who is labelling</h1>
      <p className="t-body mt-[var(--s3)]">
        Nobody is chosen to label on this tablet yet. Each label is saved under the labeller&apos;s own name, so
        pick your name and enter your PIN first.
      </p>
      <Link
        href="/teach-shadow/labelling"
        className="btn mt-[var(--s4)] inline-flex min-h-[var(--tap)] items-center text-[length:var(--t-md)]"
      >
        ☰ Choose who is labelling
      </Link>
      </Laid>
    </div>
  );
}

/**
 * The labelling tablet's bar on the annotation page (PUNCH-1 4b): who is
 * labelling, the time left, and the one way to hand over, which goes through
 * the hand-over screen's PIN pad.
 */
function LabellingBar({ mode }: { readonly mode: LabellingModeState }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), LABELLING_RECHECK_MS);
    return () => window.clearInterval(timer);
  }, []);
  const left = minutesLeft(mode.endsAtLocalMs, now);
  const { lay } = useBench('teachShadow');
  return (
    <div {...lay('mat-leather--raised border-b border-[color:rgb(var(--brass-400-rgb)_/_.22)] px-[var(--s5)] py-[var(--s3)]', `${s.room} ${t.hand}`)}>
      <div {...lay('mx-auto flex w-full max-w-5xl flex-wrap items-center justify-between gap-[var(--s3)]', undefined, true)}>
        <p className="t-body">
          {`Labelling: ${mode.displayName} · ends in ${left} ${left === 1 ? 'minute' : 'minutes'}`}
        </p>
        <Link
          href="/teach-shadow/labelling"
          className="btn inline-flex min-h-[var(--tap)] items-center text-[length:var(--t-md)]"
        >
          ⇄ Switch labeller
        </Link>
      </div>
    </div>
  );
}
