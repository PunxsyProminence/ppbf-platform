'use client';

import { FormEvent, useEffect, useRef, useState } from 'react';
import RoleStandaloneView from '@/components/RoleStandaloneView';
import { apiBase } from '@/lib/apiBase';
import { formatGymDateTimeShort, formatGymTimeOfDay, gymDayIso } from '@/src/lib/gymTime';
import { GymRegisteredOfficeLine } from '@/components/PrintSheet';
import BackHome from '@/components/BackHome';
import { useRoomNames } from '@/src/client/roomNames';
import { SESSION_TOTAL_DIMENSIONS, SPARRING_LOG_FIELD_KEYS } from '@/src/server/pilot/formulas/types';
import CapWarningNotices, { type CapWarning, isCapWarningList } from '@/components/CapWarningNotices';
import MedicalRestrictionNotice from '@/components/MedicalRestrictionNotice';

type OpponentStance = 'Orthodox' | 'Southpaw' | 'Switch';
type PunchType = 'Jab' | 'Cross' | 'Hook' | 'Uppercut' | 'Body' | 'Other';

const PUNCH_TYPES: PunchType[] = ['Jab', 'Cross', 'Hook', 'Uppercut', 'Body', 'Other'];

/* The contact scale, 0-3, in the words the log has always shown. Its index is
   the stored contact_level. */
const CONTACT_LEVELS = ['None', 'Light', 'Moderate', 'Heavy'] as const;

/* A box left blank is not counted, so it is sent as null -- never as 0
   (OD-2026-12-02-005 item 7: an unknown value never looks complete or zero).
   A typed 0 is a real 0. */
function countOrNull(raw: string): number | null {
  return raw.trim() ? Number(raw) : null;
}

const RECOVERY_NOTES_MAX_LENGTH = 300;
/* SPAR-3 PR b (22F-F2; OVERWATCH GO A on #2596): an adult athlete may say who
   they sparred with, as free text on their own entry. No roster is read and
   nothing names anybody to them. The server accepts it only from an adult
   athlete on their own record; the box shows only when it says so. */
const PARTNER_NOTE_MAX_LENGTH = 80;
const MINUTES_WORKED_MAX = 120;

/* How the "Punch you threw most" choice reads in a sentence. */
const PUNCH_TYPE_PLURAL: Record<PunchType, string> = {
  Jab: 'jabs',
  Cross: 'crosses',
  Hook: 'hooks',
  Uppercut: 'uppercuts',
  Body: 'body shots',
  Other: 'other punches',
};

/* Walk 20 "New 2": the boxes speak to whoever is holding the page. The boxer
   logging their own session reads "you"; a coach logging for an athlete reads
   about the athlete, as the staff intro already does ("what they threw"). */
const WORDS = {
  athlete: {
    rounds: 'Rounds you finished',
    punchType: 'Punch you threw most',
    taken: 'Punches you took',
    takenMeaning: 'Every punch that touched you, blocked and glancing ones included.',
    weight: 'Your weight (kg, if you want)',
    focus: 'I did the thing we were working on',
    notesPlaceholder: 'How you felt after, anything that hurt, anything you want to work on...',
    landedOverThrown: 'You cannot land more than you threw. Check those two numbers.',
    threw: 'you threw',
    landed: 'you landed',
    record: 'your record',
    fillIn: 'Fill this in after you spar.',
    roundsFinished: 'the rounds you finished',
    holdReview: 'A training hold that covers contact is on for you, so a coach has been asked to look at why there was contact.',
  },
  staff: {
    rounds: 'Rounds they finished',
    punchType: 'Punch they threw most',
    taken: 'Punches they took',
    takenMeaning: 'Every punch that touched them, blocked and glancing ones included.',
    weight: 'Their weight (kg, if you want)',
    focus: 'They did the thing we were working on',
    notesPlaceholder: 'How they felt after, anything that hurt, anything to work on...',
    landedOverThrown: 'They cannot land more than they threw. Check those two numbers.',
    threw: 'they threw',
    landed: 'they landed',
    record: 'their record',
    fillIn: 'Fill this in after they spar.',
    roundsFinished: 'the rounds they finished',
    holdReview: 'A training hold that covers contact is on for this athlete, so a coach has been asked to look at why there was contact.',
  },
} as const;
type Words = (typeof WORDS)[keyof typeof WORDS];

// Deep-Track: the rich data-entry path for athletes/coaches willing to take
// the time to log a full sparring session, in exchange for the formula
// engine actually being able to compute Accuracy, Connect Differential,
// Contact Exposure, Focus Attainment, and 7-Day Weight Change from it.
interface DeepTrackResult {
  ok: boolean;
  // How many observations the server actually accepted. Zero means nothing was
  // recorded at all, which the athlete must be told to re-enter; anything above
  // zero is a kept record they must not submit a second time.
  savedCount: number;
  // Set when the server raised a safety review because contact was logged for an
  // athlete with no current medical clearance. The submission still succeeded --
  // the record is kept deliberately -- but the athlete should be told, not left
  // to discover it from a coach later.
  safetyReviewRaised: boolean;
  // What earns clearance, from the gate's own requirement_text -- the "teaching
  // moment" doctrine: a stop names what's missing and where to fix it, not just
  // that it happened. Undefined when no review was raised.
  safetyReviewLesson: string | undefined;
  // SPAR-2 20H-F6: contact during a training hold that covers contact raised
  // a review (a near miss a coach receives). Told, like the clearance review.
  holdReviewRaised: boolean;
  // OBS-1: a number saved but the calculations after it did not run.
  calculationFailed: boolean;
  // USA Boxing medical restriction (lane P22b, Q2/Q8). `restrictionRefused`:
  // the server refused the contact numbers because a restriction is on file;
  // the rest still saved. `restrictionMessage`: the server's own words (on
  // file, minimum end date, release needed), from the refusal or the note.
  restrictionRefused: boolean;
  onlyRestrictionRefused: boolean;
  restrictionMessage: string | undefined;
  /* BODYMASS-1, 19A-F4: the server's words when it refused the weight (0 or
     below); undefined when it did not. Nothing else of the entry is touched. */
  weightRefusedMessage: string | undefined;
  /* How many sent this press neither saved nor were refused (restriction or
     weight): lost or failed, so not known to be on record. */
  notSavedOtherwise: number;
  /* The coach-set cap check, which the route answers to staff (OD-2026-10-04-004: warn, never block).
     Null: nothing that brings one was saved this press. */
  capCheck: CapAnswer | null;
  // How many observations this press sent (a retry sends only what is not stored).
  sentCount: number;
  // Every idempotency key now on record for this entry.
  stored: ReadonlySet<string>;
  /* 21H-F3: some POST got no answer, so the entry was read back before
     anything was said. 'failed': that read failed too, so what the lost
     ones stored is not known. 'none': every POST was answered. */
  recheck: 'none' | 'read' | 'failed';
}

/** The warnings, or 'unreadable': it saved and no check came back. */
type CapAnswer = CapWarning[] | 'unreadable';
const readCapAnswer = (warnings: unknown): CapAnswer => (isCapWarningList(warnings) ? warnings : 'unreadable');
/** Each contact number of one entry can bring one: "over" speaks first, then any that came back. */
const strongest = (checks: ReadonlyArray<CapAnswer | null | undefined>): CapAnswer | null => {
  const came = checks.filter((check): check is CapWarning[] => Array.isArray(check));
  return came.find((check) => check.some((warning) => warning.kind === 'stage_above_cap')) ?? came[0]
    ?? (checks.includes('unreadable') ? 'unreadable' : null);
};
/** What the route checks against the cap: every contact number above 0, and a contact level that was not answered. */
const bringsCapCheck = (observation: { kind: string; value: number | null }) => (observation.value === null
  ? observation.kind === 'contact_level'
  : observation.value > 0 && CONTACT_KINDS.has(observation.kind));

function CapCheck({ check }: { check: CapAnswer | null }) {
  if (check === null) return null;
  return check === 'unreadable' ? (
    <p className="m-0 text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-200)]" role="status">
      The cap check did not come back, so this entry was not checked against a cap.
    </p>
  ) : <CapWarningNotices warnings={check} uncheckedRole="status" />;
}

/* Calculation lines (OBS-1): the server's `calculation.failed` answer, in the
   page's words. The page does not say when the results will run. */
/* The kinds the route's contact gates read (contactClearanceGate.ts,
   CONTACT_OBSERVATION_KINDS). */
const CONTACT_KINDS: ReadonlySet<string> = new Set(['contact_level', 'contact_rounds', 'punch_absorbed']);

const CALCULATION_NOT_RUN = ' The numbers are on record, but the results from them were not worked out this time.';
const RECALCULATION_NOT_RUN = ' Results the old number fed were not worked out again.';

/* 20H-F2: what a retry after a partial save carries. A press is a retry only
   when it sends exactly what the unfinished try sent (`submission`), for the
   same athlete, on the same gym day. Then it reuses the contextId and
   observedAt, so every observation has the same idempotency key as before: a
   key already on record is not sent again, and one whose answer was lost is
   answered by the route with the stored row (repository.ts: same key, same
   identity) rather than stored twice. Anything else -- a changed box, another
   athlete, another day -- is a new entry, so stored numbers are never mixed
   with edited ones and an old try never captures a later session. */
interface PendingRetry {
  athleteId: string;
  contextId: string;
  observedAt: string;
  submission: string;
  stored: ReadonlySet<string>;
  /* BODYMASS-1: the server refused this try's weight. Then a press whose boxes
     differ from it ONLY in the weight still continues this entry, so fixing
     the weight never sends the rest a second time. The refused weight was not
     stored, so its key is free for the fixed one. */
  weightRefused?: boolean;
}

/* BODYMASS-1, 19A-F4 (Overwatch Q1 A on #2725): the words the server's
   refusal uses (athleteBodyMass.ts, BODY_MASS_ABOVE_ZERO_MESSAGE). */
const WEIGHT_ABOVE_ZERO = 'Enter a weight above 0.';
const WEIGHT_REFUSED_CODE = 'BODY_MASS_AT_OR_BELOW_ZERO';

/** The entry's boxes without its weight, to tell whether only the weight changed. */
function withoutWeight(submission: string): string {
  try {
    const parsed = JSON.parse(submission) as Array<{ kind?: unknown }>;
    return JSON.stringify(parsed.filter((observation) => observation.kind !== 'body_weight'));
  } catch {
    return submission;
  }
}

/** One observation of an entry, before it has a context. */
interface DeepTrackObservation {
  kind: string;
  value: number | null;
  unit: string;
  dimensions?: Record<string, string | number | boolean>;
  /* Keeps a whole-session count's idempotency key apart from the per-type
     observation of the same kind in this context. */
  keySuffix?: string;
}

function buildDeepTrackObservations(input: {
  /* Each null when left blank (or, for contact, when no level was chosen). */
  totalRoundsCompleted: number | null;
  contactLevel: number | null;
  punchType: PunchType;
  punchesAttempted: number | null;
  punchesLanded: number | null;
  punchesAbsorbed: number | null;
  focusAchieved: boolean | null;
  recoveryNotes: string;
  /* '' when blank or not offered: then nothing is sent. */
  partnerNote: string;
  bodyWeightKg: number | null;
  opponentStance: OpponentStance;
  /* The "Whole session" boxes: null when left blank, never sent as zero. */
  allThrown: number | null;
  allLanded: number | null;
  minutesWorked: number | null;
}): DeepTrackObservation[] {
  const baseDimensions = { opponentStance: input.opponentStance };

  const observations: DeepTrackObservation[] = [
    // The contact pair is sent with a level only when contact actually
    // happened. The rounds field on this form is TOTAL session rounds, so
    // sending it as 'contact_rounds' for a contact level of 0 ('None') would
    // report rounds of contact for a bag-work session -- which files a
    // contact-without-clearance safety flag against an athlete who honestly
    // logged that no contact occurred. Omitting the whole pair keeps the
    // formula engine's pair-per-context invariant intact and contributes
    // exactly what a zero-contact session should to Contact Exposure:
    // nothing.
    // No level chosen is UNKNOWN, not None (OD-2026-12-02-005 item 7): both
    // halves go as null. Contact rounds is null too, because the rounds box
    // counts every round, not rounds of contact. A null is never contact
    // (isContactObservation), so it raises no flag and is never refused.
    ...(input.contactLevel === null
      ? [
          { kind: 'contact_level', value: null, unit: 'level_0_3', dimensions: baseDimensions },
          { kind: 'contact_rounds', value: null, unit: 'count', dimensions: baseDimensions },
        ]
      : input.contactLevel > 0
        ? [
            { kind: 'contact_level', value: input.contactLevel, unit: 'level_0_3', dimensions: baseDimensions },
            { kind: 'contact_rounds', value: input.totalRoundsCompleted, unit: 'count', dimensions: baseDimensions },
          ]
        : []),
    // Always sent, a blank as null: a null is a gap, never a 0 (MVP-03 and
    // MVP-04 run only when filled in), and it can be filled in later with Fix
    // a number, which can only fix an entry that exists.
    { kind: 'punch_attempted', value: input.punchesAttempted, unit: 'count', dimensions: { punchType: input.punchType } },
    { kind: 'punch_landed', value: input.punchesLanded, unit: 'count', dimensions: { punchType: input.punchType } },
    { kind: 'punch_absorbed', value: input.punchesAbsorbed, unit: 'count', dimensions: baseDimensions },
    { kind: 'focus_achieved', value: input.focusAchieved === null ? null : input.focusAchieved ? 1 : 0, unit: 'boolean_0_1' },
  ];

  // WHOLE SESSION (Jason 2026-10-17, "B: Longer sparring form"). The three
  // boxes are always sent, a blank one as null: data completeness (MVP-10)
  // counts a blank as a gap (Overwatch QD3), and a null is never a value for
  // MVP-02/04/05, which run only when the box was filled in. Tagged
  // SESSION_TOTAL_DIMENSIONS so the detector can tell the whole-session landed
  // count from the per-type one above, and with the box's fieldKey.
  const box = (fieldKey: string) => ({ ...SESSION_TOTAL_DIMENSIONS, fieldKey });
  observations.push(
    { kind: 'punch_count', value: input.allThrown, unit: 'count', dimensions: box(SPARRING_LOG_FIELD_KEYS.allThrown) },
    { kind: 'punch_landed', value: input.allLanded, unit: 'count', dimensions: box(SPARRING_LOG_FIELD_KEYS.allLanded), keySuffix: 'session_total' },
    { kind: 'active_time', value: input.minutesWorked, unit: 'minutes', dimensions: box(SPARRING_LOG_FIELD_KEYS.minutesWorked) },
  );
  // Rounds are always sent, a blank box as null, so filling "All punches
  // thrown" or the rounds themselves later (Fix a number) can still give
  // punches per round. MVP-02 runs only when rounds are filled in.
  observations.push({ kind: 'round_count', value: input.totalRoundsCompleted, unit: 'count', dimensions: { ...SESSION_TOTAL_DIMENSIONS } });

  if (input.bodyWeightKg != null) {
    observations.push({ kind: 'body_weight', value: input.bodyWeightKg, unit: 'kilograms' });
  }

  const notes = input.recoveryNotes.trim();
  if (notes.length > 0) {
    observations.push({
      kind: 'recovery_notes',
      value: 1,
      unit: 'text_present_0_1',
      // The observations API rejects any dimension string over 300 characters
      // outright, so the note is bounded to what the record can hold.
      dimensions: { notes: notes.slice(0, RECOVERY_NOTES_MAX_LENGTH) },
    });
  }

  // Blank sends nothing: no observation, never an "unknown" or a zero.
  const partner = input.partnerNote.trim();
  if (partner.length > 0) {
    observations.push({
      kind: 'sparring_partner_note',
      value: 1,
      unit: 'text_present_0_1',
      dimensions: { partner: partner.slice(0, PARTNER_NOTE_MAX_LENGTH) },
    });
  }

  return observations;
}

async function submitDeepTrackObservations(input: {
  athleteId: string;
  contextId: string;
  observedAt: string;
  observations: DeepTrackObservation[];
  /* Keys a partial save already stored for this contextId (empty on a first try). */
  stored: ReadonlySet<string>;
}): Promise<DeepTrackResult> {
  const keyed = input.observations.map((observation) => ({
    ...observation,
    key: observation.keySuffix
      ? `${input.contextId}-${observation.kind}-${observation.keySuffix}`
      : `${input.contextId}-${observation.kind}`,
  }));
  const toSend = keyed.filter((observation) => !input.stored.has(observation.key));

  const sendOne = async (observation: (typeof toSend)[number]) => {
    const response = await fetch(`${apiBase()}/api/pilot/shadow/formulas/observations`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      athleteId: input.athleteId,
      contextId: input.contextId,
      kind: observation.kind,
      value: observation.value,
      unit: observation.unit,
      dimensions: observation.dimensions ?? {},
      observedAt: input.observedAt,
      idempotencyKey: observation.key,
    }),
    });

    const payload = (await response.json().catch(() => ({}))) as {
      safetyReview?: { raised?: boolean; lesson?: string };
      holdReview?: { raised?: boolean };
      calculation?: { failed?: boolean };
      code?: string;
      error?: string;
      medical_restriction_note?: { message?: string };
      cap_check?: { warnings?: unknown };
    };
    const capWarnings = payload.cap_check?.warnings;
    const restrictionRefused = response.status === 403 && payload.code === 'MEDICAL_RESTRICTION';
    const weightRefused = response.status === 400 && payload.code === WEIGHT_REFUSED_CODE;
    const noteMessage = payload.medical_restriction_note?.message;
    return {
      key: observation.key,
      ok: response.ok,
      safetyReviewRaised: payload.safetyReview?.raised === true,
      safetyReviewLesson: payload.safetyReview?.lesson,
      holdReviewRaised: response.ok && payload.holdReview?.raised === true,
      calculationFailed: response.ok && payload.calculation?.failed === true,
      capCheck: response.ok && bringsCapCheck(observation) ? readCapAnswer(capWarnings) : undefined,
      restrictionRefused,
      weightRefusedMessage: weightRefused
        ? (typeof payload.error === 'string' ? payload.error : WEIGHT_ABOVE_ZERO)
        : undefined,
      restrictionMessage: typeof noteMessage === 'string'
        ? noteMessage
        : restrictionRefused && typeof payload.error === 'string'
          ? payload.error.replace(/^Not saved: /, '')
          : undefined,
    };
  };
  const results = await Promise.allSettled(toSend.map(sendOne));

  const fulfilled = results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
  const stored = new Set(input.stored);
  for (const value of fulfilled) {
    if (value.ok) stored.add(value.key);
  }

  /* 21H-F3: a POST with no answer may have stored before the answer was
     lost. Read the entry back before saying anything: each number the read
     lists for this entry is on record. The read lists only the counts Fix a
     number can change and the partner note, so a lost contact level, focus,
     weight or recovery note stays unknown and goes again with the retry, which
     a stored key answers with the stored row (repository.ts,
     saveFormulaObservation). */
  const lost = toSend.filter((_, index) => results[index].status === 'rejected');
  let recheck: DeepTrackResult['recheck'] = 'none';
  /* 24D-F3: the read-back proves a number is on record, not whether the
     calculations after it ran; only the route's answer says that. So a found
     number is sent once more under its same key: the stored key answers with
     the stored row (no second record) and runs the calculations again, and
     that answer is the one counted. If it is lost too, the number is not
     confirmed and goes again on the next press, as a lost contact number. */
  const found: typeof toSend = [];
  if (lost.length > 0) {
    const entries = await readSparringEntries(input.athleteId);
    recheck = entries ? 'read' : 'failed';
    const onRecord = entries?.find((entry) => entry.contextId === input.contextId)?.observations ?? [];
    for (const observation of lost) {
      // A contact number is sent again even when on record: its answer is
      // what says a clearance or hold review was raised, and a resend of the
      // stored key brings that answer back without a second near miss.
      if (CONTACT_KINDS.has(observation.kind)) continue;
      const sessionTotal = isSessionTotal({ dimensions: observation.dimensions ?? {} });
      if (onRecord.some((item) => item.kind === observation.kind && isSessionTotal(item) === sessionTotal)) {
        found.push(observation);
      }
    }
  }
  const resent = await Promise.allSettled(found.map(sendOne));
  for (const result of resent) {
    if (result.status !== 'fulfilled') continue;
    fulfilled.push(result.value);
    if (result.value.ok) stored.add(result.value.key);
  }
  const savedCount = fulfilled.filter((value) => value.ok).length;

  return {
    sentCount: results.length,
    stored,
    recheck,
    ok: savedCount === results.length,
    savedCount,
    // Any one of the contact observations tripping the gate is enough; they all
    // concern the same session.
    safetyReviewRaised: fulfilled.some((value) => value.safetyReviewRaised),
    safetyReviewLesson: fulfilled.find((value) => value.safetyReviewLesson)?.safetyReviewLesson,
    holdReviewRaised: fulfilled.some((value) => value.holdReviewRaised),
    calculationFailed: fulfilled.some((value) => value.calculationFailed),
    capCheck: strongest(fulfilled.map((value) => value.capCheck)),
    restrictionRefused: fulfilled.some((value) => value.restrictionRefused),
    // Everything that did not save was refused for the restriction (nothing
    // lost to the network or a server fault), so the rest really is on record.
    onlyRestrictionRefused: savedCount + fulfilled.filter((value) => value.restrictionRefused).length === results.length,
    restrictionMessage: fulfilled.find((value) => value.restrictionMessage)?.restrictionMessage,
    weightRefusedMessage: fulfilled.find((value) => value.weightRefusedMessage)?.weightRefusedMessage,
    notSavedOtherwise: results.length - savedCount
      - fulfilled.filter((value) => !value.ok && (value.restrictionRefused || value.weightRefusedMessage !== undefined)).length,
  };
}

/* FIX A NUMBER. A mistyped count used to be permanent from this screen: the
   observations route has always accepted a correction (supersedesObservationId,
   re-running every calculation the old number fed), but nothing here sent one,
   so the only fix was an API call with hand-copied observation ids. This lists
   the recent entries (GET on the same route, punch numbers only) and posts a
   correction per changed number. The old number stays on record as replaced.

   Corrections go one at a time, in order. Each one re-runs the calculations
   its old number fed, and a later one must see the earlier one stored.
   Copy in this block is PROPOSED (lane L50). */
type CorrectableKind = 'punch_attempted' | 'punch_landed' | 'punch_absorbed' | 'punch_count' | 'round_count' | 'contact_rounds' | 'active_time';
type CorrectableField = 'thrown' | 'landed' | 'taken' | 'allThrown' | 'rounds' | 'contactRounds' | 'allLanded' | 'minutesWorked';

/* `sessionTotal` separates the whole-session counts from the per-type ones:
   one entry can hold two punch_landed numbers. */
const CORRECTABLE_FIELDS: ReadonlyArray<{ field: CorrectableField; kind: CorrectableKind; sessionTotal: boolean; label: string }> = [
  { field: 'thrown', kind: 'punch_attempted', sessionTotal: false, label: 'Thrown' },
  { field: 'landed', kind: 'punch_landed', sessionTotal: false, label: 'Landed' },
  { field: 'taken', kind: 'punch_absorbed', sessionTotal: false, label: 'Punches taken' },
  { field: 'allThrown', kind: 'punch_count', sessionTotal: true, label: 'All punches thrown' },
  { field: 'rounds', kind: 'round_count', sessionTotal: true, label: 'Rounds you finished' },
  // 21H-F1: shown only for an entry logged with contact (it has a
  // contact_rounds record), so cleared contact rounds can be put back.
  { field: 'contactRounds', kind: 'contact_rounds', sessionTotal: false, label: 'Rounds with contact' },
  { field: 'allLanded', kind: 'punch_landed', sessionTotal: true, label: 'All punches landed' },
  { field: 'minutesWorked', kind: 'active_time', sessionTotal: true, label: 'Minutes of actual work' },
];

interface SparringEntryObservation {
  observationId: string;
  kind: string;
  value: number | null;
  unit: string;
  dimensions: Record<string, string | number | boolean | null>;
  observedAt: string;
}

interface SparringEntry {
  contextId: string;
  observedAt: string;
  observations: SparringEntryObservation[];
}

function isSessionTotal(observation: Pick<SparringEntryObservation, 'dimensions'>): boolean {
  return Object.entries(SESSION_TOTAL_DIMENSIONS)
    .every(([key, value]) => observation.dimensions[key] === value);
}

function entryObservation(entry: SparringEntry, field: CorrectableField) {
  const spec = CORRECTABLE_FIELDS.find((item) => item.field === field)!;
  return entry.observations.find((observation) => (
    observation.kind === spec.kind && isSessionTotal(observation) === spec.sessionTotal
  ));
}

/** The adult's own note of who they sparred with on this entry, if any. */
function entryPartner(entry: SparringEntry): string | null {
  const partner = entry.observations.find((observation) => observation.kind === 'sparring_partner_note')?.dimensions.partner;
  return typeof partner === 'string' && partner.trim() ? partner.trim() : null;
}

/**
 * When this athlete's newest entry was logged, or none found, or that the read failed. Blank boxes are sent as null
 * and listed too, so any entry from this page is found, unless all its counts failed to save: "none found", never
 * "nothing logged".
 */
type LastEntry = { observedAt: string } | 'none' | 'failed';

/**
 * Read once when the page knows whose log it is: the newest entry, and whether
 * this athlete may name a sparring partner (false when the read fails; the box
 * then stays hidden).
 */
async function readOnOpen(subject: string): Promise<{ partnerNoteAllowed: boolean; lastEntry: LastEntry }> {
  try {
    const response = await fetch(
      `${apiBase()}/api/pilot/shadow/formulas/observations?athlete_id=${encodeURIComponent(subject)}&limit=1`,
      { method: 'GET', credentials: 'include' },
    );
    if (!response.ok) return { partnerNoteAllowed: false, lastEntry: 'failed' };
    const payload = (await response.json()) as { partner_note_allowed?: unknown; entries?: SparringEntry[] };
    return {
      partnerNoteAllowed: payload.partner_note_allowed === true,
      lastEntry: !Array.isArray(payload.entries) ? 'failed' : payload.entries[0] ?? 'none',
    };
  } catch {
    return { partnerNoteAllowed: false, lastEntry: 'failed' };
  }
}

function entryLabel(entry: SparringEntry): string {
  const punchType = entryObservation(entry, 'thrown')?.dimensions.punchType
    ?? entryObservation(entry, 'landed')?.dimensions.punchType;
  const when = formatGymDateTimeShort(entry.observedAt) ?? 'Unknown time';
  return typeof punchType === 'string' ? `${when} · ${punchType}` : when;
}

/** One athlete's recent entries from the observations route; null when the read fails. */
async function readSparringEntries(subject: string): Promise<SparringEntry[] | null> {
  try {
    const response = await fetch(
      `${apiBase()}/api/pilot/shadow/formulas/observations?athlete_id=${encodeURIComponent(subject)}&limit=5`,
      { method: 'GET', credentials: 'include' },
    );
    if (!response.ok) return null;
    const payload = (await response.json()) as { entries?: SparringEntry[] };
    return payload.entries ?? [];
  } catch {
    return null;
  }
}

function FixSparringEntry({ athleteId, words, savedTick }: { athleteId: string | null; words: Words; savedTick: number }) {
  const [entries, setEntries] = useState<SparringEntry[]>([]);
  const [listState, setListState] = useState<'idle' | 'loading' | 'loaded' | 'unavailable'>('idle');
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<Partial<Record<CorrectableField, string>>>({});
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [capCheck, setCapCheck] = useState<CapAnswer | null>(null);
  const fieldLabel = (field: CorrectableField, label: string) => (field === 'rounds' ? words.rounds : label);

  // Only the newest read is shown, whichever finishes last.
  const readSeq = useRef(0);
  async function loadEntries(subject: string) {
    const seq = ++readSeq.current;
    setListState('loading');
    const found = await readSparringEntries(subject);
    if (seq !== readSeq.current) return;
    setEntries(found ?? []);
    setListState(found ? 'loaded' : 'unavailable');
  }

  /* 20H-F4: a session logged above while the list is open is read into it.
     Only an open list is re-read; a closed one waits for its button. The tick
     seen at mount is not a new save. The list stays on screen while it is read
     again. A save that lands while the list is loading waits for that read
     to finish and then reads again, since that read may predate the save. */
  const handledTick = useRef(savedTick);
  useEffect(() => {
    if (savedTick === handledTick.current || listState === 'loading') return;
    handledTick.current = savedTick;
    if (listState !== 'loaded' || !athleteId) return;
    const seq = ++readSeq.current;
    void readSparringEntries(athleteId).then((found) => {
      if (seq !== readSeq.current) return;
      setEntries(found ?? []);
      setListState(found ? 'loaded' : 'unavailable');
    });
  }, [savedTick, listState, athleteId]);

  function startEditing(entry: SparringEntry) {
    const values: Partial<Record<CorrectableField, string>> = {};
    for (const { field } of CORRECTABLE_FIELDS) {
      const observation = entryObservation(entry, field);
      if (observation) values[field] = observation.value == null ? '' : String(observation.value);
    }
    setDraft(values);
    setEditing(entry.contextId);
    setMessage('');
    setCapCheck(null);
  }

  async function saveFix(entry: SparringEntry) {
    if (!athleteId) return;
    const changes = CORRECTABLE_FIELDS.flatMap(({ field }) => {
      const observation = entryObservation(entry, field);
      const raw = draft[field];
      if (!observation || raw === undefined) return [];
      // A cleared box means "not counted" -- the same as leaving it blank on
      // the log -- so the stored number is replaced by null rather than kept,
      // for the per-type counts and rounds as for the whole-session boxes
      // (OD-2026-12-02-005 item 7). A box that was already blank stays so.
      if (raw.trim() === '') {
        return observation.value != null
          ? [{ field, observation, value: null as number | null }]
          : [];
      }
      const value: number | null = Number(raw);
      return value === observation.value ? [] : [{ field, observation, value }];
    });
    if (changes.some(({ field, value }) => value != null && field !== 'minutesWorked' && (!Number.isInteger(value) || value < 0))) {
      setMessage('Counts are whole numbers, 0 or more.');
      return;
    }
    // The log's own rounds box takes 1-12 (min/max on the input).
    if (changes.some(({ field, value }) => field === 'rounds' && value != null && (value < 1 || value > 12))) {
      setMessage(`${words.rounds} has to be between 1 and 12.`);
      return;
    }
    if (changes.some(({ field, value }) => field === 'minutesWorked' && value != null && (!Number.isFinite(value) || value < 1 || value > MINUTES_WORKED_MAX))) {
      setMessage(`Minutes of actual work has to be between 1 and ${MINUTES_WORKED_MAX}.`);
      return;
    }
    // The log's own rounds box takes 1-12; so does contact rounds, its copy.
    if (changes.some(({ field, value }) => field === 'contactRounds' && value != null && (value < 1 || value > 12))) {
      setMessage('Rounds with contact has to be between 1 and 12.');
      return;
    }
    const finalValue = (field: CorrectableField) => {
      const change = changes.find((item) => item.field === field);
      return change ? change.value : entryObservation(entry, field)?.value ?? null;
    };
    /* 20H-F1: with contact, the log files the rounds twice -- round_count and
       contact_rounds, the same number (buildDeepTrackObservations). A fixed
       rounds number replaces both, contact rounds first, so a lost connection
       stops before the rounds change and the two never disagree. A contact
       rounds that a medical restriction refuses (a raised contact count) is
       named and the rest of the fix still goes: the restriction holds back
       contact, never the rounds themselves. A blank contact rounds is not
       followed: it cannot be told apart from "contact not answered".
       21H-F1: so it has its own box, and a number put in it by hand wins over
       the follow. */
    const roundsChange = changes.find((change) => change.field === 'rounds');
    const contactChange = changes.find((change) => change.field === 'contactRounds');
    const contactRounds = entry.observations.find((observation) => observation.kind === 'contact_rounds');
    // Followed only while it still equals the old rounds, as the log filed
    // it: a contact rounds fixed by hand to differ is the person's number.
    const follows = Boolean(roundsChange
      && !contactChange
      && contactRounds
      && contactRounds.value != null
      && contactRounds.value === roundsChange.observation.value
      && contactRounds.value !== roundsChange.value);
    const finalRounds = finalValue('rounds');
    const finalContact = follows ? finalRounds : finalValue('contactRounds');
    if (finalContact != null && finalRounds != null && finalContact > finalRounds) {
      setMessage(`Rounds with contact can't be more than ${words.roundsFinished}. Check those two numbers.`);
      return;
    }
    const thrown = finalValue('thrown');
    const landed = finalValue('landed');
    if (thrown != null && landed != null && landed > thrown) {
      setMessage(words.landedOverThrown);
      return;
    }
    const wholeThrown = finalValue('allThrown');
    const wholeLanded = finalValue('allLanded');
    if (wholeThrown != null && wholeLanded != null && wholeLanded > wholeThrown) {
      setMessage("All punches landed can't be more than all punches thrown. Check those two numbers.");
      return;
    }
    // The same two checks the log itself makes (onSubmit).
    const typeName = (() => {
      const punchType = entryObservation(entry, 'thrown')?.dimensions.punchType;
      return typeof punchType === 'string' && punchType in PUNCH_TYPE_PLURAL
        ? PUNCH_TYPE_PLURAL[punchType as PunchType]
        : 'punches';
    })();
    if (wholeThrown != null && thrown != null && wholeThrown < thrown) {
      setMessage(`All punches thrown can't be fewer than the ${typeName} ${words.threw} above. Check those numbers.`);
      return;
    }
    if (wholeLanded != null && landed != null && wholeLanded < landed) {
      setMessage(`All punches landed can't be fewer than the ${typeName} ${words.landed} above. Check those numbers.`);
      return;
    }
    if (changes.length === 0) {
      setMessage('Nothing changed.');
      return;
    }
    // Contact rounds, followed or typed, always goes just before the rounds.
    const queue: Array<{ observation: SparringEntryObservation; value: number | null }> = changes.flatMap((change) => {
      if (change === contactChange && roundsChange) return [];
      if (change !== roundsChange) return [change];
      if (contactChange) return [contactChange, change];
      return follows && contactRounds ? [{ observation: contactRounds, value: change.value }, change] : [change];
    });

    const subject = athleteId;
    setSaving(true);
    let saved = 0;
    let safetyLesson: string | null | undefined;
    let restrictionRefused = false;
    let holdReviewRaised = false;
    let calculationNotRun = '';
    let noAnswer = false;
    try {
      for (const { observation, value } of queue) {
        const response = await fetch(`${apiBase()}/api/pilot/shadow/formulas/observations`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            athleteId: subject,
            contextId: entry.contextId,
            kind: observation.kind,
            value,
            unit: observation.unit,
            dimensions: observation.dimensions,
            observedAt: observation.observedAt,
            // One key per replaced observation: a retry of this exact fix is
            // the same record, and fixing the fix replaces the new one.
            idempotencyKey: `${entry.contextId}-${observation.kind}-fix-${observation.observationId}`,
            supersedesObservationId: observation.observationId,
          }),
        }).catch(() => null);
        // Staff only: the route checks no cap on an athlete's own fix.
        const capAsked = words === WORDS.staff && bringsCapCheck({ kind: observation.kind, value });
        if (!response) {
          // It may have stored: then nothing else would say that no check was seen.
          if (capAsked) setCapCheck('unreadable');
          noAnswer = true;
          break;
        }
        if (!response.ok) {
          if (response.status === 403 && observation.kind === 'contact_rounds') {
            const refusal = (await response.json().catch(() => ({}))) as { code?: string };
            if (refusal.code === 'MEDICAL_RESTRICTION') {
              restrictionRefused = true;
              continue;
            }
          }
          break;
        }
        saved += 1;
        // The route's contact gate runs on a correction exactly as on a new
        // entry; when it raises a review, say so the way the log above does.
        const payload = (await response.json().catch(() => ({}))) as {
          safetyReview?: { raised?: boolean; lesson?: string };
          holdReview?: { raised?: boolean };
          calculation?: { failed?: boolean; steps?: unknown };
          cap_check?: { warnings?: unknown };
        };
        if (capAsked) setCapCheck(readCapAnswer(payload.cap_check?.warnings));
        if (payload.safetyReview?.raised) safetyLesson = payload.safetyReview.lesson ?? null;
        if (payload.holdReview?.raised) holdReviewRaised = true;
        if (payload.calculation?.failed) {
          const steps = Array.isArray(payload.calculation.steps) ? payload.calculation.steps : [];
          if (steps.includes('recalculation') && !calculationNotRun.includes(RECALCULATION_NOT_RUN)) {
            calculationNotRun += RECALCULATION_NOT_RUN;
          }
          if ((steps.includes('auto_calculation') || steps.length === 0) && !calculationNotRun.includes(CALCULATION_NOT_RUN)) {
            calculationNotRun += CALCULATION_NOT_RUN;
          }
        }
      }
    } finally {
      setSaving(false);
    }

    setEditing(null);
    const restrictionLine = restrictionRefused
      ? ' Contact rounds stay as they were: a USA Boxing medical restriction is on file, so a contact number cannot go up.'
      : '';
    const outcome = saved + (restrictionRefused ? 1 : 0) === queue.length
      // A fix of contact rounds alone that the restriction refused changed nothing.
      ? saved === 0
        ? `Nothing changed.${restrictionLine}`
        : `Fixed. The old number stays on record as replaced.${restrictionLine}`
      // 21H-F3: a fix whose answer was lost may have stored; the list read
      // below is what is on record.
      : noAnswer
        ? `No answer came back for that fix. The numbers below are what is on record now; check them before fixing again.${restrictionLine}`
        : saved === 0
          ? 'That fix did not save. Check your connection and try again.'
          : `Only part of that fix saved. The numbers below are what is on record now.${restrictionLine}`;
    setMessage((safetyLesson !== undefined
      ? `${outcome} There is no current medical clearance on file for this athlete, so your coach has been asked to look at it.${safetyLesson ? ` ${safetyLesson}` : ''}`
      : outcome)
      + (holdReviewRaised ? ` ${words.holdReview}` : '')
      + calculationNotRun);
    await loadEntries(subject);
  }

  return (
    <section aria-labelledby="fixEntryHeading" className="px-[var(--s5)] pb-[var(--s6)]">
      <div className="mat-leather grid gap-[var(--s4)] rounded-[var(--r-lg)] p-[var(--s5)]">
        <h2 id="fixEntryHeading" className="t-command m-0" style={{ fontSize: 'var(--t-lg)' }}>Fix a number</h2>
        <p className="m-0 text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-300)]">
          Typed a count wrong? Open a recent entry and put the right number in.
        </p>
        <button
          type="button"
          onClick={() => { if (athleteId) void loadEntries(athleteId); }}
          disabled={!athleteId || listState === 'loading'}
          className="btn btn--ghost min-h-[var(--tap)] justify-self-start disabled:cursor-not-allowed disabled:opacity-50"
        >
          {listState === 'loading' ? 'Loading…' : 'Show recent entries'}
        </button>
        {message && <p className="m-0 text-[length:var(--t-md)] text-[color:var(--bone-200)]" role="status">{message}</p>}
        <CapCheck check={capCheck} />
        {listState === 'unavailable' && (
          <p className="m-0 text-[length:var(--t-md)] text-[var(--restricted-ink)]">
            Recent entries could not be loaded. Try again.
          </p>
        )}
        {listState === 'loaded' && entries.length === 0 && (
          <p className="m-0 text-[length:var(--t-md)] text-[color:var(--bone-300)]">No sparring entries yet.</p>
        )}
        {entries.length > 0 && (
          <ul className="m-0 grid list-none gap-[var(--s3)] p-0">
            {entries.map((entry) => (
              <li key={entry.contextId} className="mat-leather--raised grid gap-[var(--s3)] rounded-[var(--r-md)] p-[var(--s4)]">
                <div className="flex flex-wrap items-center justify-between gap-[var(--s3)]">
                  <p className="t-label m-0">{entryLabel(entry)}</p>
                  {entryPartner(entry) && (
                    <p className="m-0 w-full text-[length:var(--t-md)] text-[color:var(--bone-200)]">Sparred with: {entryPartner(entry)}</p>
                  )}
                  {editing !== entry.contextId && (
                    <button
                      type="button"
                      onClick={() => startEditing(entry)}
                      disabled={saving}
                      className="btn btn--ghost min-h-[var(--tap)]"
                    >
                      Fix
                    </button>
                  )}
                </div>
                {editing === entry.contextId ? (
                  <div className="grid gap-[var(--s3)]">
                    <div className="grid gap-[var(--s3)] sm:grid-cols-3">
                      {CORRECTABLE_FIELDS.filter(({ field }) => draft[field] !== undefined).map(({ field, label }) => (
                        <div key={field} className="field">
                          <label htmlFor={`fix-${entry.contextId}-${field}`} className="t-label">{fieldLabel(field, label)}</label>
                          <input
                            id={`fix-${entry.contextId}-${field}`}
                            type="number"
                            min={0}
                            step={field === 'minutesWorked' ? '0.5' : '1'}
                            value={draft[field] ?? ''}
                            onChange={(event) => setDraft((current) => ({ ...current, [field]: event.target.value }))}
                            className="input input--kiosk"
                          />
                        </div>
                      ))}
                    </div>
                    <div className="flex flex-wrap gap-[var(--s3)]">
                      <button type="button" onClick={() => void saveFix(entry)} disabled={saving} className="btn min-h-[var(--tap)]">
                        {saving ? 'Saving…' : 'Save fix'}
                      </button>
                      <button type="button" onClick={() => setEditing(null)} disabled={saving} className="btn btn--ghost min-h-[var(--tap)]">
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <p className="t-data m-0 text-[length:var(--t-md)]">
                    {CORRECTABLE_FIELDS
                      .filter(({ field }) => entryObservation(entry, field))
                      .map(({ field, label }) => `${fieldLabel(field, label)} ${entryObservation(entry, field)?.value ?? '—'}`)
                      .join(' · ')}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

/**
 * Who is filling this in. The page behaves differently for the two, and the
 * difference is not cosmetic: an athlete IS the subject of the record, a coach
 * has to say which athlete the record is about.
 *
 * 'unknown' is the state before the session read answers, and the state it
 * lands in if that read fails -- never a default of 'athlete', which would put
 * an athlete's voice on a coach's screen and leave a coach with no picker.
 */
type LogActor = 'unknown' | 'athlete' | 'staff';

/** An option on the staff athlete picker, as GET /api/pilot/coach/athletes returns it. */
interface AuthorizedAthlete {
  athlete_id: string;
  full_name: string;
}

export default function SparringTelemetryPage() {
  /* The athlete this log is ABOUT.
     For an athlete it is themselves and cannot be anything else. For staff it
     is whatever they pick, and it starts empty -- there is no sensible default
     subject for a coach, and defaulting to the first name on a list is how a
     session gets filed against the wrong child. */
  const [athleteId, setAthleteId] = useState<string | null>(null);
  const [actor, setActor] = useState<LogActor>('unknown');
  // The eyebrow in the gym's words, the athlete's and the staff's form (RN-3; Q-A A).
  const names = useRoomNames();
  /* The picker's options, from the CENTRAL access contract by way of
     /api/pilot/coach/athletes -- for a coach, every live athlete of their own
     gym (issue #1480), the set the observations route's
     assertActorCanAccessAthlete admits.
     Deliberately NOT /api/pilot/athletes/list: that route is a display
     projection with field redaction, not the access contract, so a picker
     built on it can drift from what the observations route accepts.

     'loaded' and 'unavailable' are distinct because an empty picker must never
     be the rendering of a failed read: "you are assigned no athletes" and "we
     could not find out who you are assigned" are different things to tell a
     coach standing on the floor. */
  const [authorizedAthletes, setAuthorizedAthletes] = useState<AuthorizedAthlete[]>([]);
  const [rosterState, setRosterState] = useState<'idle' | 'loading' | 'loaded' | 'unavailable'>('idle');
  /* Rounds, contact and the per-type counts start blank, like the whole-session
     boxes: an untouched one is unknown and is sent as null, never as a number
     the athlete did not give (OD-2026-12-02-005 item 7). */
  const [totalRoundsCompleted, setTotalRoundsCompleted] = useState('');
  const [opponentStance, setOpponentStance] = useState<OpponentStance>('Orthodox');
  const [contactLevel, setContactLevel] = useState<number | null>(null);
  const [punchType, setPunchType] = useState<PunchType>('Jab');
  const [punchesAttempted, setPunchesAttempted] = useState('');
  const [punchesLanded, setPunchesLanded] = useState('');
  const [punchesAbsorbed, setPunchesAbsorbed] = useState('');
  const [focusAchieved, setFocusAchieved] = useState<boolean | null>(null);
  const [bodyWeightKg, setBodyWeightKg] = useState('');
  const [allThrown, setAllThrown] = useState('');
  const [allLanded, setAllLanded] = useState('');
  const [minutesWorked, setMinutesWorked] = useState('');
  const [recoveryNotes, setRecoveryNotes] = useState('');
  const [partnerNote, setPartnerNote] = useState('');
  /* Shown only when the server says this is an adult athlete on their own log. */
  const [partnerNoteAllowed, setPartnerNoteAllowed] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  /* When this page last saved something; null until it has. Until then the page
     says what the record holds (lastEntry), never "Nothing logged yet" on its
     own word: a reload used to say that over a saved entry. */
  const [lastSubmitted, setLastSubmitted] = useState<string | null>(null);
  const [lastEntry, setLastEntry] = useState<LastEntry | null>(null);
  // Only the newest pick's read is shown, whichever finishes last.
  const openSeq = useRef(0);
  /* Stays until the next entry, or until staff pick another athlete. */
  const [capCheck, setCapCheck] = useState<CapAnswer | null>(null);
  /* null shows what the record holds, in the words of whoever holds the page. */
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [retry, setRetry] = useState<PendingRetry | null>(null);
  /* Bumped after any save that stored something, so an open Fix a number list
     reads the new session in (20H-F4). */
  const [savedTick, setSavedTick] = useState(0);
  const words: Words = actor === 'staff' ? WORDS.staff : WORDS.athlete;

  /* 20H-F3: every box back to how the page opens. A pending retry needs no
     clearing: it is bound to its athlete and its exact boxes. Used for staff only: when the athlete changes and when a save finishes, so
     one athlete's numbers can never be sent for another. */
  function clearForm() {
    setTotalRoundsCompleted('');
    setOpponentStance('Orthodox');
    setContactLevel(null);
    setPunchType('Jab');
    setPunchesAttempted('');
    setPunchesLanded('');
    setPunchesAbsorbed('');
    setFocusAchieved(null);
    setBodyWeightKg('');
    setAllThrown('');
    setAllLanded('');
    setMinutesWorked('');
    setRecoveryNotes('');
    setPartnerNote('');
  }

  function chooseAthlete(next: string | null) {
    if (isSubmitting) return;
    setAthleteId(next);
    clearForm();
    // "Saved to <the last athlete>" never stands over the next one.
    setStatusMessage(null);
    setLastSubmitted(null);
    setCapCheck(null);
    setLastEntry(null);
    const seq = ++openSeq.current;
    if (next) void readOnOpen(next).then((read) => { if (seq === openSeq.current) setLastEntry(read.lastEntry); });
  }

  useEffect(() => {
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/auth/session`, { method: 'POST', credentials: 'include' });
        const payload = (await response.json()) as {
          authenticated?: boolean;
          role?: string;
          athlete_id?: string | null;
        };
        if (!response.ok || !payload.authenticated) {
          return;
        }

        /* An athlete is only ever allowed to be themselves, so their subject
           comes off the session and no picker is drawn. Anyone else who may
           be on this page -- the role gate and the observations route agree on
           coach, organization_admin and admin -- picks. */
        if (payload.role === 'athlete') {
          if (payload.athlete_id) {
            const self = payload.athlete_id;
            setAthleteId(self);
            setActor('athlete');
            void readOnOpen(self).then((read) => {
              setPartnerNoteAllowed(read.partnerNoteAllowed);
              setLastEntry(read.lastEntry);
            });
          }
          return;
        }

        setActor('staff');
        setRosterState('loading');
        try {
          const rosterResponse = await fetch(`${apiBase()}/api/pilot/coach/athletes`, {
            method: 'GET',
            credentials: 'include',
          });
          if (!rosterResponse.ok) {
            throw new Error('roster');
          }
          const rosterPayload = (await rosterResponse.json()) as { items?: AuthorizedAthlete[] };
          setAuthorizedAthletes(
            (rosterPayload.items ?? []).filter(
              (item) => typeof item?.athlete_id === 'string' && item.athlete_id.trim().length > 0,
            ),
          );
          setRosterState('loaded');
        } catch {
          // An empty picker here would read as "you have no athletes", which
          // this read did not establish.
          setAuthorizedAthletes([]);
          setRosterState('unavailable');
        }
      } catch {
        // actor stays 'unknown' and submission stays disabled below.
      }
    })();
  }, []);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (!athleteId) {
      /* Two different reasons the subject can be missing, and they need two
         different sentences. Telling a coach who has simply not chosen anybody
         yet that they have been signed out sends them to the login screen to
         fix a dropdown. */
      setStatusMessage(actor === 'staff'
        ? 'Choose which athlete this session is for before saving it.'
        : 'You are not signed in any more. Sign in again and this will save.');
      return;
    }
    // The last entry's warning says "Saved.": it never stands beside a check below that refuses this one.
    if (retry?.athleteId !== athleteId) setCapCheck(null);
    // Every check below runs only on numbers actually entered; a blank box
    // never stops a save.
    const rounds = countOrNull(totalRoundsCompleted);
    const thrown = countOrNull(punchesAttempted);
    const landed = countOrNull(punchesLanded);
    const taken = countOrNull(punchesAbsorbed);
    const wholeThrown = countOrNull(allThrown);
    const wholeLanded = countOrNull(allLanded);
    const wholeMinutes = countOrNull(minutesWorked);
    if ([thrown, landed, taken, wholeThrown, wholeLanded].some((value) => value != null && (!Number.isInteger(value) || value < 0))) {
      setStatusMessage('Counts are whole numbers, 0 or more.');
      return;
    }
    if (rounds != null && (!Number.isInteger(rounds) || rounds < 1 || rounds > 12)) {
      setStatusMessage(`${words.rounds} has to be between 1 and 12.`);
      return;
    }
    if (thrown != null && landed != null && landed > thrown) {
      setStatusMessage(words.landedOverThrown);
      return;
    }
    if (wholeThrown != null && wholeLanded != null && wholeLanded > wholeThrown) {
      setStatusMessage("All punches landed can't be more than all punches thrown. Check those two numbers.");
      return;
    }
    if (wholeThrown != null && thrown != null && wholeThrown < thrown) {
      setStatusMessage(`All punches thrown can't be fewer than the ${PUNCH_TYPE_PLURAL[punchType]} ${words.threw} above. Check those numbers.`);
      return;
    }
    if (wholeLanded != null && landed != null && wholeLanded < landed) {
      setStatusMessage(`All punches landed can't be fewer than the ${PUNCH_TYPE_PLURAL[punchType]} ${words.landed} above. Check those numbers.`);
      return;
    }
    if (wholeMinutes != null && (!Number.isFinite(wholeMinutes) || wholeMinutes < 1 || wholeMinutes > MINUTES_WORKED_MAX)) {
      setStatusMessage(`Minutes of actual work has to be between 1 and ${MINUTES_WORKED_MAX}.`);
      return;
    }
    // BODYMASS-1, 19A-F4: a weight of 0 or below was stored, never counted and
    // could not be corrected. Nothing is sent; every box stays as typed.
    if (bodyWeightKg.trim() && Number(bodyWeightKg) <= 0) {
      setStatusMessage(WEIGHT_ABOVE_ZERO);
      return;
    }

    setIsSubmitting(true);
    const observations = buildDeepTrackObservations({
      totalRoundsCompleted: rounds,
      contactLevel,
      punchType,
      punchesAttempted: thrown,
      punchesLanded: landed,
      punchesAbsorbed: taken,
      focusAchieved,
      recoveryNotes,
      partnerNote: actor === 'athlete' && partnerNoteAllowed ? partnerNote : '',
      bodyWeightKg: bodyWeightKg.trim() ? Number(bodyWeightKg) : null,
      opponentStance,
      allThrown: wholeThrown,
      allLanded: wholeLanded,
      minutesWorked: wholeMinutes,
    });
    const submission = JSON.stringify(observations);
    /* 20H-F2: the same boxes, for the same athlete, on the same gym day,
       continue the entry an unfinished try started (PendingRetry). */
    const pending = retry
      && retry.athleteId === athleteId
      && (retry.submission === submission
        || (retry.weightRefused === true && withoutWeight(retry.submission) === withoutWeight(submission)))
      && gymDayIso(retry.observedAt) === gymDayIso(new Date())
      ? retry
      : null;
    const contextId = pending?.contextId ?? `sparring_${Date.now()}`;
    const observedAt = pending?.observedAt ?? new Date().toISOString();
    /* The athlete this save is for, fixed now: the picker is locked while it
       runs, and its "Saved to" line names this athlete whatever happens next. */
    const subject = athleteId;
    const savedForName = subjectName;
    // A retry continues the same entry, so its warning stays with it.
    if (!pending) setCapCheck(null);

    try {
      const {
        ok, savedCount, safetyReviewRaised, safetyReviewLesson, holdReviewRaised, calculationFailed,
        restrictionRefused, onlyRestrictionRefused, restrictionMessage, sentCount, stored, recheck,
        weightRefusedMessage, notSavedOtherwise, capCheck: capAnswer,
      } = await submitDeepTrackObservations({
        athleteId: subject,
        contextId,
        observedAt,
        observations,
        stored: pending?.stored ?? new Set(),
      });

      // Finished: everything is on record, or all that is not was refused for
      // a medical restriction (the lines that say "do not put it in again").
      const finished = ok || (restrictionRefused && onlyRestrictionRefused);
      // Kept until finished, nothing-saved included: a POST whose answer was
      // lost may still have stored, and the same key finds that row.
      // A finished save drops only its own athlete's retry.
      setRetry((current) => (finished
        ? (current && current.athleteId !== subject ? current : null)
        : { athleteId: subject, contextId, observedAt, submission, stored, weightRefused: weightRefusedMessage !== undefined }));
      // Staff only: the route checks no cap on an athlete's own save.
      if (actor === 'staff') setCapCheck((current) => strongest([current, capAnswer]));
      if (savedCount > 0) {
        setSavedTick((tick) => tick + 1);
        setLastSubmitted(formatGymTimeOfDay(new Date()) ?? '');
      }
      const priorStored = (pending?.stored.size ?? 0) > 0;
      // How to finish an unfinished save without storing twice.
      const retryLine = ' Press Log This Session again without changing anything to send the rest.';

      /* BODYMASS-1: the server refused the weight (a try sent before this
         page checked it, or any caller the check missed). An answer, not a
         lost connection: say so, keep every box, and let a fixed weight
         finish this same entry (PendingRetry.weightRefused). */
      if (weightRefusedMessage !== undefined) {
        setStatusMessage(`The weight was not saved. ${weightRefusedMessage}`
          + (notSavedOtherwise === 0
            ? (restrictionRefused ? '' : ` Everything else is on ${words.record}.`)
            // Lost or failed answers may still have stored: not confirmed,
            // never "not saved". The same key finds a stored row on the next press.
            : savedCount > 0 || priorStored
              ? ` Some of the rest is on ${words.record}; the rest of it is not confirmed yet -- check your connection.`
              : ` None of the rest is confirmed on ${words.record} yet -- check your connection.`)
          + (restrictionRefused
            ? ' The contact numbers were not saved: a USA Boxing medical restriction is on file.'
              + (restrictionMessage ? ` ${restrictionMessage}` : '')
            : '')
          + ' Fix the weight, or clear it, and press Log This Session again: what is already on '
          + `${words.record} is not saved twice.`
          // What the numbers that did go through raised or missed: said now,
          // since a stored number is not sent again (reviewer 1).
          + (safetyReviewRaised
            ? ' There is no current medical clearance on file for this athlete, so your coach has been asked to look at it.'
            : '')
          + (holdReviewRaised ? ` ${words.holdReview}` : '')
          + (calculationFailed ? CALCULATION_NOT_RUN : ''));
        return;
      }

      if (savedCount === 0 && sentCount > 0 && !(priorStored && finished)) {
        // A refusal for a medical restriction is named here too, not left
        // for the next press to discover.
        const restrictionTail = restrictionRefused
          ? ' The contact numbers were not saved: a USA Boxing medical restriction is on file.'
            + (restrictionMessage ? ` ${restrictionMessage}` : '')
          : '';
        setStatusMessage((priorStored
          ? `Some of it saved, some did not -- check your connection. What went through is on ${words.record}.${retryLine}`
          // 21H-F3: some answers never came back. A read-back lists only the
          // counts, and a request still on its way can land after it, so it
          // never proves nothing stored: press again, the same entry.
          : recheck === 'failed'
            ? 'No answer came back, and the record could not be checked. Press Log This Session again without '
              + 'changing anything: a number that did save is not saved twice.'
            : recheck === 'read'
              ? 'No answer came back, and the record does not confirm any of it yet. Press Log This Session again without '
                + 'changing anything: a number that did save is not saved twice.'
              : 'Nothing saved. None of this got through -- check your connection '
                + 'and put it in again.')
          + restrictionTail);
        return;
      }
      if (finished && actor === 'staff') clearForm();

      // The ordinary-path copy does not tell the athlete a coach sees this
      // (Jason, D10: "No"), although /coach/athlete-intelligence now reads the
      // results calculated from it. The safety exceptions are different --
      // missing medical clearance, or contact during a hold, file a flagged
      // near miss a coach really receives -- so that branch keeps saying so.
      // SPAR-2 20H-F6: a hold review is said the same way, after the
      // clearance one when both were raised.
      const clearanceLine = ' There is no current medical clearance on file for this athlete, so '
        + 'your coach has been asked to look at it.';
      const savedMessage = (safetyReviewRaised || holdReviewRaised
        ? 'Saved.'
          + (safetyReviewRaised ? clearanceLine : '')
          + (holdReviewRaised ? ` ${words.holdReview}` : '')
          + ' What you wrote is kept -- do not put it in again.'
          + (safetyReviewLesson ? ` ${safetyReviewLesson}` : '')
        : actor === 'staff'
          ? `Saved to ${savedForName ?? 'this athlete'}'s training record.`
          : 'Saved to your training record.')
        + (calculationFailed ? CALCULATION_NOT_RUN : '');
      // What a save that did not finish still raised or missed: reviews and
      // calculations of the numbers that did go through.
      const partialTail = (safetyReviewRaised ? clearanceLine : '')
        + (holdReviewRaised ? ` ${words.holdReview}` : '')
        + (calculationFailed ? CALCULATION_NOT_RUN : '');

      // P22b: a USA Boxing medical restriction refused the contact numbers
      // (contact level, contact rounds, punches taken) and the rest saved. Say
      // so in the server's words rather than blaming the connection.
      if (restrictionRefused) {
        setStatusMessage('The contact numbers were not saved: a USA Boxing medical restriction is on file. '
          + (onlyRestrictionRefused
            ? `Everything else is on ${words.record} -- do not put it in again.`
            : `Some of the rest did not save either -- check your connection. What went through is on ${words.record}.${retryLine}`)
          + (restrictionMessage ? ` ${restrictionMessage}` : '')
          + partialTail);
        return;
      }

      setStatusMessage(ok
        ? savedMessage + (restrictionMessage ? ` ${restrictionMessage}` : '')
        : `Some of it saved, some did not -- check your connection. What went through is on ${words.record}.${retryLine}`
          + partialTail);
    } finally {
      setIsSubmitting(false);
    }
  }

  // "Not set" until a level is chosen: no choice is unknown, not None.
  const contactLevelLabel = contactLevel === null ? 'Not set' : CONTACT_LEVELS[contactLevel] ?? 'Not set';
  /* The chosen athlete's name, from the option the server returned -- never
     from anything the client composed. Undefined until a choice is made, and
     for an athlete logging their own session, where there is no picker. */
  const subjectName = authorizedAthletes.find((item) => item.athlete_id === athleteId)?.full_name;

  const lastEntryWhen = lastEntry !== null && typeof lastEntry === 'object'
    ? formatGymDateTimeShort(lastEntry.observedAt) ?? 'Unknown time'
    : null;
  const idleLine = lastEntry === 'none'
    ? `No entry found here yet. ${words.fillIn}`
    : lastEntry === 'failed'
      ? `Recent entries could not be loaded. ${words.fillIn}`
      : lastEntryWhen !== null
        ? `Last entry here: ${lastEntryWhen}. ${words.fillIn}`
        : words.fillIn;
  const lastSavedLine = lastSubmitted ?? lastEntryWhen
    ?? (lastEntry === 'none' ? 'None found'
      : lastEntry === 'failed' ? 'Could not be loaded'
        : athleteId ? 'Loading…' : 'Not set');

  return (
    /* This page had no role gate at all -- every sibling athlete route wraps in
       RoleStandaloneView, this one rendered the full form to a signed-out
       visitor and relied entirely on the API route's own requireRole to
       reject the eventual submit. The data was never actually exposed
       (observations/route.ts enforces this exact role list server-side), but
       the page shell painted for anyone, which every other gated surface
       refuses to do. RoleStandaloneView's own <main> now supplies the room
       ground and background this page used to set on its own top-level
       element, so those classes move off it to avoid nesting two <main>s.

       allowedRoles matches observations/route.ts, not just ['athlete']:
       buildingMap.ts already lists this route as OPEN rather than
       athlete-only, and the API accepts coach and admin roles too -- a coach
       logging a session on a shared tablet is a real path, not a leftover.
       Server-side that list is ['athlete', 'coach', 'organization_admin',
       'admin']; client-side ClubRole's 'admin' already represents
       organization_admin (roleRoutes.ts), and platform_owner (Omega) is
       deliberately absent here for the same reason it's absent from #414's
       film-study proposals route -- Omega is broader in breadth but strictly
       narrower in depth, and this is an ordinary operational surface, not
       one of the surfaces Omega is scoped for.
       roleLabel is a description of the surface, not a claim about who's
       allowed, matching how multi-role pages elsewhere name themselves
       (Evidence Review, Decision Loop Review) rather than naming one role. */
    <RoleStandaloneView roleLabel="Sparring Log" routeLabel="/athlete/dashboard/sparring" allowedRoles={['athlete', 'coach', 'admin']} showShellHeader={false} room="floor">
      {/* The night console's voice was on a child's sparring screen. "Combat
          Telemetry Log", "SHADOW formula engine surface", "Track D/E ·
          Deep-Track" -- telemetry is the After Hours room's own Feel word, and
          this is the gym floor: brick, caged lamps, and a coach in the corner
          saying short things. roleLabel above has said "Sparring Log" all
          along; the page now agrees with it.

          bg-[var(--hide-950)] is off the band too. It is not the dead
          page-level kind -- this header is a CHILD of the room, so the ink
          really did paint over the brick the room hangs, on the one strip
          across the top of the screen. The brass rule below it is what
          separates the header from the form; it never needed a second ground
          to do that. */}
      <header className="flex flex-wrap items-center justify-between gap-[var(--s4)] border-b-[3px] border-[color:var(--brass-500)] px-[var(--s5)] py-[var(--s4)]">
        <div>
          {/* The page's voice follows who is holding it. "Your entry" over
              "Your training record" is written to the boxer whose record it
              is; a coach filling this in for a child is not that reader, and
              copy that tells them it is their own record is the same kind of
              small untruth this file's tests already police in the save
              messages. */}
          <p className="t-eyebrow">{actor === 'staff' ? names.name('card:coach-entry') : names.name('card:your-entry')}</p>
          <h1 className="t-command mt-[var(--s2)]" style={{ fontSize: 'var(--t-xl)' }}>Sparring Log</h1>
          <div className="mt-[var(--s3)]"><BackHome /></div>
        </div>
        <span className="plaque">{actor === 'staff' ? 'Athlete training record' : 'Your training record'}</span>
      </header>
      {/* The member's own USA Boxing medical restriction, while one is in
          force (lane P22c, OW25-06 A); one neutral "could not be checked" line
          when the read fails (OD-2026-11-17-009 ruling 3); nothing otherwise.
          Self only, so it is mounted for the boxer, not for a coach entering
          for them. */}
      {actor === 'athlete' && (
        <div className="px-[var(--s5)] pt-[var(--s4)]"><MedicalRestrictionNotice /></div>
      )}

      <form onSubmit={onSubmit} className="px-[var(--s5)] py-[var(--s6)]">
        <div className="grid items-start gap-[var(--s5)] lg:grid-cols-[var(--split-major)_var(--split-minor)]">
          <section className="mat-leather--raised grid gap-[var(--s5)] rounded-[var(--r-lg)] p-[var(--s6)]">
            <div className="grid gap-[var(--s2)]">
              <h2 className="t-command m-0" style={{ fontSize: 'var(--t-lg)' }}>What happened today</h2>
              <p className="m-0 text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-300)]">
                {actor === 'staff'
                  ? 'Rounds, contact, what they threw, what landed, what they took, and how they came out of it.'
                  : 'Rounds, contact, what you threw, what landed, what you took, and how you felt after. It takes a couple of minutes and it is the most complete record of your own work you can keep.'}
              </p>
            </div>

            {/* WHO THIS SESSION IS ABOUT -- staff only.

                This page has admitted coach and admin since it gained its role
                gate, the observations route has accepted a coach submission for
                an authorized athlete for just as long, and the page's own
                comment calls a coach logging on a shared tablet "a real path".
                It was not one. The subject came from payload.athlete_id on the
                session read, a coach's session carries none, and the submit
                button was therefore disabled forever with nothing on screen
                saying why. Reproduced before it was changed.

                The options come from /api/pilot/coach/athletes -- the central
                access contract -- and the submitted id is always one of them.
                This narrows the control; it does not authorize anything. The
                observations route's assertActorCanAccessAthlete is still the
                boundary and is untouched. */}
            {actor === 'staff' && (
              <div className="grid gap-[var(--s3)]">
                <div className="field">
                  <label htmlFor="subjectAthlete" className="t-label">Which athlete is this for</label>
                  <select
                    id="subjectAthlete"
                    value={athleteId ?? ''}
                    onChange={(event) => chooseAthlete(event.target.value || null)}
                    disabled={isSubmitting || rosterState !== 'loaded' || authorizedAthletes.length === 0}
                    className="select input--kiosk"
                  >
                    <option value="">
                      {rosterState === 'loading' ? 'Loading your athletes...' : 'Choose an athlete'}
                    </option>
                    {authorizedAthletes.map((item) => (
                      <option key={item.athlete_id} value={item.athlete_id}>{item.full_name}</option>
                    ))}
                  </select>
                </div>

                {rosterState === 'unavailable' && (
                  <div className="rounded-[var(--r-md)] border-2 border-[var(--restricted)] bg-[rgba(0,0,0,.28)] p-[var(--s3)]">
                    <p className="m-0 text-[length:var(--t-md)] font-semibold text-[var(--restricted-ink)]">
                      Your athletes could not be loaded, so there is nobody to choose. This is not a
                      statement that your gym has none -- reload and try again. Write the session down
                      on paper in the meantime; do not guess an athlete here.
                    </p>
                  </div>
                )}

                {rosterState === 'loaded' && authorizedAthletes.length === 0 && (
                  <p className="m-0 text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-300)]">
                    There are no active athletes in your gym yet, so there is nobody you can log a session
                    for. An administrator adds athletes to the gym.
                  </p>
                )}
              </div>
            )}

            <div className="grid gap-[var(--s5)] sm:grid-cols-2">
              <div className="field">
                <label htmlFor="roundsCompleted" className="t-label">{words.rounds}</label>
                <input
                  id="roundsCompleted"
                  type="number"
                  min={1}
                  max={12}
                  step="1"
                  value={totalRoundsCompleted}
                  onChange={(event) => setTotalRoundsCompleted(event.target.value)}
                  className="input input--kiosk"
                />
              </div>

              <div className="field">
                <label htmlFor="opponentStance" className="t-label">Their stance</label>
                <select
                  id="opponentStance"
                  value={opponentStance}
                  onChange={(event) => setOpponentStance(event.target.value as OpponentStance)}
                  className="select input--kiosk"
                >
                  <option value="Orthodox">Orthodox</option>
                  <option value="Southpaw">Southpaw</option>
                  <option value="Switch">Switch</option>
                </select>
              </div>

              {actor === 'athlete' && partnerNoteAllowed && (
                <div className="field">
                  <label htmlFor="sparringPartner" className="t-label">Who you sparred with (optional)</label>
                  <input
                    id="sparringPartner"
                    type="text"
                    autoComplete="off"
                    maxLength={PARTNER_NOTE_MAX_LENGTH}
                    value={partnerNote}
                    onChange={(event) => setPartnerNote(event.target.value)}
                    className="input input--kiosk"
                  />
                </div>
              )}
            </div>

            {/* Four choices, none picked at the start (Overwatch Q2 A on #2307).
                The old 0-3 slider always sat on a value, so it could not say
                "not answered", and the value it rested on could never be
                chosen: tapping it fired no change. */}
            <fieldset className="m-0 grid gap-[var(--s3)] border-0 p-0">
              <legend className="t-label mb-[var(--s3)] p-0">How hard the contact was</legend>
              <div className="grid grid-cols-2 gap-[var(--s3)] sm:grid-cols-4">
                {CONTACT_LEVELS.map((label, level) => (
                  <label
                    key={label}
                    className="flex min-h-[var(--tap)] cursor-pointer items-center gap-[var(--s3)] text-[length:var(--t-md)]"
                  >
                    <input
                      type="radio"
                      name="contactLevel"
                      value={level}
                      checked={contactLevel === level}
                      onChange={() => setContactLevel(level)}
                      className="h-[21px] w-[21px] accent-[var(--brass-600)]"
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </div>
            </fieldset>

            <div className="grid gap-[var(--s5)] sm:grid-cols-3">
              <div className="field">
                <label htmlFor="punchType" className="t-label">{words.punchType}</label>
                <select
                  id="punchType"
                  value={punchType}
                  onChange={(event) => setPunchType(event.target.value as PunchType)}
                  className="select input--kiosk"
                >
                  {PUNCH_TYPES.map((type) => (
                    <option key={type} value={type}>{type}</option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="punchesAttempted" className="t-label">Thrown</label>
                <input
                  id="punchesAttempted"
                  type="number"
                  min={0}
                  step="1"
                  value={punchesAttempted}
                  onChange={(event) => setPunchesAttempted(event.target.value)}
                  className="input input--kiosk"
                />
              </div>
              <div className="field">
                <label htmlFor="punchesLanded" className="t-label">Landed</label>
                <input
                  id="punchesLanded"
                  type="number"
                  min={0}
                  step="1"
                  value={punchesLanded}
                  onChange={(event) => setPunchesLanded(event.target.value)}
                  className="input input--kiosk"
                />
              </div>
            </div>

            <div className="grid gap-[var(--s5)] sm:grid-cols-2">
              <div className="field">
                <label htmlFor="punchesAbsorbed" className="t-label">{words.taken}</label>
                <input
                  id="punchesAbsorbed"
                  type="number"
                  min={0}
                  step="1"
                  value={punchesAbsorbed}
                  onChange={(event) => setPunchesAbsorbed(event.target.value)}
                  aria-describedby="punchesAbsorbedMeaning"
                  className="input input--kiosk"
                />
                {/* What counts as taken (OD-2026-12-02-005 item 5): every
                    contact, blocked and glancing included. */}
                <p id="punchesAbsorbedMeaning" className="m-0 text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-300)]">
                  {words.takenMeaning}
                </p>
              </div>
              <div className="field">
                <label htmlFor="bodyWeight" className="t-label">{words.weight}</label>
                <input
                  id="bodyWeight"
                  type="number"
                  min={0}
                  step="0.1"
                  value={bodyWeightKg}
                  onChange={(event) => setBodyWeightKg(event.target.value)}
                  placeholder="Leave blank to skip"
                  className="input input--kiosk"
                />
              </div>
            </div>

            {/* WHOLE SESSION -- copy accepted by Overwatch 2026-10-17 (lane L50). */}
            <div className="grid gap-[var(--s3)]">
              <h3 className="t-label m-0">Whole session</h3>
              <p className="m-0 text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-300)]">
                {actor === 'staff'
                  ? 'Every punch they threw, every round. Leave a box blank if nobody counted it.'
                  : "Every punch, every round. Leave a box blank if you didn't count it."}
              </p>
              <div className="grid gap-[var(--s5)] sm:grid-cols-3">
                <div className="field">
                  <label htmlFor="allThrown" className="t-label">All punches thrown</label>
                  <input
                    id="allThrown"
                    type="number"
                    min={0}
                    step="1"
                    value={allThrown}
                    onChange={(event) => setAllThrown(event.target.value)}
                    className="input input--kiosk"
                  />
                </div>
                <div className="field">
                  <label htmlFor="allLanded" className="t-label">All punches landed</label>
                  <input
                    id="allLanded"
                    type="number"
                    min={0}
                    step="1"
                    value={allLanded}
                    onChange={(event) => setAllLanded(event.target.value)}
                    className="input input--kiosk"
                  />
                </div>
                <div className="field">
                  <label htmlFor="minutesWorked" className="t-label">Minutes of actual work</label>
                  <input
                    id="minutesWorked"
                    type="number"
                    min={1}
                    max={MINUTES_WORKED_MAX}
                    step="0.5"
                    value={minutesWorked}
                    onChange={(event) => setMinutesWorked(event.target.value)}
                    placeholder="Round time only, not rest"
                    className="input input--kiosk"
                  />
                </div>
              </div>
            </div>

            <label className="flex min-h-[var(--tap)] cursor-pointer items-center gap-[var(--s3)] text-[length:var(--t-md)]">
              <input
                type="checkbox"
                checked={focusAchieved === true}
                onChange={(event) => setFocusAchieved(event.target.checked)}
                className="h-[21px] w-[21px] accent-[var(--brass-600)]"
              />
              <span>{words.focus}</span>
            </label>

            <div className="field">
              <label htmlFor="recoveryNotes" className="t-label">Notes on how it went</label>
              <textarea
                id="recoveryNotes"
                value={recoveryNotes}
                onChange={(event) => setRecoveryNotes(event.target.value)}
                maxLength={RECOVERY_NOTES_MAX_LENGTH}
                placeholder={words.notesPlaceholder}
                className="textarea input--kiosk h-[89px]"
              />
            </div>

            <button
              type="submit"
              disabled={isSubmitting || !athleteId}
              className="btn btn--kiosk disabled:cursor-not-allowed disabled:opacity-50 disabled:grayscale"
            >
              {isSubmitting ? 'Saving…' : 'Log This Session'}
            </button>
          </section>

          <aside className="mat-leather grid gap-[var(--s5)] rounded-[var(--r-lg)] p-[var(--s5)]">
            <div className="grid gap-[var(--s2)]">
              <p className="t-eyebrow m-0">Where this stands</p>
              <p className="m-0 text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-200)]" role="status">{statusMessage ?? idleLine}</p>
            </div>

            <CapCheck check={capCheck} />

            <div className="grid gap-[var(--s4)] sm:grid-cols-2">
              <div className="mat-leather--raised rounded-[var(--r-md)] p-[var(--s4)]">
                <p className="t-label m-0">Rounds</p>
                <p className="t-data m-0 mt-[var(--s2)]" style={{ fontSize: 'var(--t-lg)' }}>{totalRoundsCompleted.trim() || 'Not set'}</p>
              </div>
              <div className="mat-leather--raised rounded-[var(--r-md)] p-[var(--s4)]">
                <p className="t-label m-0">Their stance</p>
                <p className="t-data m-0 mt-[var(--s2)]" style={{ fontSize: 'var(--t-lg)' }}>{opponentStance}</p>
              </div>
              {actor === 'athlete' && partnerNoteAllowed && partnerNote.trim() && (
                <div className="mat-leather--raised rounded-[var(--r-md)] p-[var(--s4)]">
                  <p className="t-label m-0">Sparred with</p>
                  <p className="t-data m-0 mt-[var(--s2)]" style={{ fontSize: 'var(--t-lg)' }}>{partnerNote.trim()}</p>
                </div>
              )}
              <div className="mat-leather--raised rounded-[var(--r-md)] p-[var(--s4)]">
                <p className="t-label m-0">Contact</p>
                <p className="t-data m-0 mt-[var(--s2)]" style={{ fontSize: 'var(--t-lg)' }}>{contactLevelLabel}</p>
              </div>
              <div className="mat-leather--raised rounded-[var(--r-md)] p-[var(--s4)]">
                <p className="t-label m-0">{lastSubmitted !== null ? 'Last saved' : 'Last entry'}</p>
                <p className="t-data m-0 mt-[var(--s2)]" style={{ fontSize: 'var(--t-md)' }}>{lastSavedLine}</p>
              </div>
            </div>

            <div className="mat-leather--raised rounded-[var(--r-md)] p-[var(--s4)] text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-200)]">
              {actor === 'staff'
                ? 'This is filed against the athlete you chose. Contact logged without a current medical clearance, or during a training hold, raises a safety review -- the record is still kept.'
                : 'Nothing here is graded and nothing here is shared with the other kids. It stays on your record, and over time it is how you can see what is actually changing instead of guessing.'}
            </div>
          </aside>
        </div>
      </form>

      {/* Keyed by athlete: a coach switching athletes gets a fresh section,
          so the previous child's entries -- including a list or a fix still
          in flight when the picker changed -- can never appear under the new
          one. A late response lands on the unmounted instance and is dropped. */}
      <FixSparringEntry key={athleteId ?? 'no-athlete'} athleteId={athleteId} words={words} savedTick={savedTick} />

      {/* Reuses PrintSheet's gym identity -- same fix as
          coach/environment/passbook-check/page.tsx, same reason. */}
      <GymRegisteredOfficeLine className="t-muted px-[var(--s5)] pb-[var(--s6)]" />
    </RoleStandaloneView>
  );
}
