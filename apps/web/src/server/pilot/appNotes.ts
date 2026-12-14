import { randomUUID } from 'node:crypto';

import { type PhysicalReadingRow, listPhysicalsIfApplied, physicalReading } from './athletePhysicals';
import { ageOnGymDay, gymToday } from './competenceCohorts';
import { query, queryOne, withTransaction } from './db';
import { athleteNotDeletedSql } from './deletedAthletes';
import { ConflictError } from './errors';
import { gymDayOf, isGatedContactLevel } from './medicalRestrictions';
import { type SparringExposureRow, membersWithSparringOn } from './sparringExposure';
import { type IncidentNote, type IncidentType, type Involved, notesForIncident } from './sparringIncidents';
import { type UsabMembershipRow, readMembershipIfApplied } from './usabMembership';

/**
 * The P14 notes engine (Backbone spine.json app_notes; plan PR #2309 "P14";
 * pilot_slice_postgres_app_note_events_migration.sql says what a showing is).
 * Lane BB-2, PR BB2-12.
 *
 * NOTES INFORM AND NEVER BLOCK. They are evaluated after a save has committed,
 * and nothing here throws to its caller: a note that cannot be evaluated is
 * listed as unchecked, and a showing that cannot be recorded still shows, in
 * full. OD-2026-10-10-007 ruling 3: no flag, warning, banner or hold.
 *
 * WHERE. The coach Sparring Exposure save (plan Q3 A: a sparring segment) for
 * the entry's member -- the partner enters only the pairing note -- and P20's
 * sparring-incident save. Staff only: shown to the person saving. Also the
 * staff saves that hand a member sparring-level work: a Coach Card (one member
 * or a group), a progression assignment and a workout issue (lane BB2-FU,
 * FU-6; plan PR #2379, OVERWATCH Q2 A). These name no partner. And End
 * session's finish, for each member whose level saved at a sparring level with
 * no sparring segment that day (lane SP14, SP-14; plan PR #2410 section 5).
 *
 * FULL OR BADGE (PK-01). A note shows in full when no full showing of that key
 * for that member was recorded in the rolling 7 days before; otherwise as a
 * badge. Two saves at the same instant may both show in full: the harmless
 * direction. A showing that cannot be recorded shows in full.
 *
 * UNKNOWN IS NEVER NONE. "On file" readings are what the records say (no
 * membership record reads "no active USA Boxing membership on file"). An input
 * that cannot be read, or one on file as unknown where the answer turns on it,
 * makes the note unchecked -- never silent. competed_as_professional 'unknown'
 * fires nothing and reads "not recorded".
 *
 * Texts: the frozen spine's app_notes as corrected by OD-2026-12-02-005 items
 * 1-3 and docs/research/claude-science/2026-12-02-usab-design-items-validation.md
 * (RF) items 5-7, 9 and section 4.
 */

export const SPARRING_NOTE_KEYS = ['no_current_physical', 'under_8_contact', 'not_covered_usab', 'usab_pairing', 'masters_check'] as const;
export type SparringNoteKey = (typeof SPARRING_NOTE_KEYS)[number];
export type AppNoteKey = SparringNoteKey | IncidentNote['key'];

export interface NoteLine {
  text: string;
  sources: readonly string[];
}

export interface AppNote {
  key: SparringNoteKey;
  /** The member the note is about; PK-01 counts full showings per member. */
  athlete_id: string;
  text: string;
  sources: readonly string[];
  /** What is on file for this member that the note rests on, each with its source. */
  lines: NoteLine[];
  /** not_covered_usab only: the standing lines (plan Q6 A), shown whenever the note shows. */
  also_not_covered?: readonly NoteLine[];
}

export interface Showing {
  display: 'full' | 'badge';
  /** The pilot.app_note_events row for the seen tap; null when the showing could not be recorded. */
  event_id: string | null;
}

export interface UncheckedNote {
  key: SparringNoteKey;
  athlete_id: string;
  reason: 'could_not_read' | 'not_recorded';
  detail: string;
}

export interface SparringNotesResult {
  notes: Array<AppNote & Showing>;
  unchecked: UncheckedNote[];
}

// ---------------------------------------------------------------------------
// Texts and sources

const RB26 = 'USA Boxing Rule Book, effective 1 Jan 2026';
const INS25 = 'USA Boxing Insurance Manual, January 2025';
const MEM = 'USA Boxing membership page, read 2026-12-02';
const RF = 'docs/research/claude-science/2026-12-02-usab-design-items-validation.md';

const TEXT: Readonly<Record<SparringNoteKey, { text: string; sources: readonly string[] }>> = {
  no_current_physical: {
    text: 'No current physical on file: no USA Boxing-style athlete physical (Masters form for Masters) within 12 months. '
      + 'The same form applies to everyone doing contact work, professionals included; a professional\'s Commission '
      + 'annual physical is recorded separately.',
    sources: ['Jason 2026-10-24', 'EXT-USAB-MEMBER-PAGE', 'EXT-USAMB-PHYS', 'EXT-PASAC-PROMO'],
  },
  under_8_contact: {
    text: 'Member is under 8; USA Boxing athlete membership starts at 8.',
    sources: ['Jason 2026-10-24', 'EXT-USAB-MEMBER-PAGE'],
  },
  // The professional reason reworded per RF item 7b: no USA Boxing document says it in those words.
  not_covered_usab: {
    text: 'Not covered by USA Boxing insurance: no active USA Boxing membership, fitness membership logged for contact, '
      + 'or a Commission event. On professionals, USA Boxing\'s insurance manual says nothing: a professional may not '
      + 'compete as an athlete, and at Pro-Am events USA Boxing covers only the amateur portion.',
    sources: ['Jason 2026-10-24', 'EXT-USAB-INS', 'EXT-USAB-2025', 'EXT-USAB-FIT', `${RB26}, Rule 1.6(2)`,
      'USA Boxing Pro-Am Events Policies and Procedures, rev. 8/2018'],
  },
  usab_pairing: {
    text: 'Pairing note when a USA Boxing member is paired with a non-member, including a professional.',
    sources: ['Jason 2026-10-24', 'EXT-USAB-R11'],
  },
  // OD-2026-12-02-005 item 2 and RF 5b: the Masters form takes MD or DO only (the spine's NP or PA is wrong).
  masters_check: {
    text: 'Masters check: no USA Boxing Masters membership on file, no Masters physical within 12 months, or age 45+ '
      + 'with no graded exercise EKG within 5 years. USA Boxing accepts only MD or DO signatures on the Masters physical.',
    sources: ['Jason 2026-10-24', 'EXT-USAB-MEMBER-PAGE', 'EXT-USAMB-PHYS', 'USA Boxing Masters Physical Form, rev. 6/2026, p.2',
      'USA Boxing Medical Handbook, rev. 15 May 2026, 10.3'],
  },
};

const line = (text: string, ...sources: string[]): NoteLine => ({ text, sources });

const UNDER_8 = line('USA Boxing minimum age 8 for membership and Prep competition.', `${RB26}, Rule 7.1(7)a`, MEM);
const ANNUAL = line('12 months from the exam date (the Medical Handbook\'s "annually according to the date" reading).',
  'USA Boxing Medical Handbook, rev. 15 May 2026, 3.1');
const NO_ACTIVE = line('No active USA Boxing membership on file.', `${INS25}, pp.4, 7`);
const PROFESSIONAL = 'competed as a professional in any combat sport (boxing, MMA, kickboxing...)';
const PRO_YES = line(`Has ${PROFESSIONAL}. Whether USA Boxing covers a former professional holding a membership in `
  + 'organised practice is not stated.', `${RB26}, Rule 1.6(2)`, 'USA Boxing Pro-Am Events Policies and Procedures, rev. 8/2018', INS25);
const PRO_NOT_RECORDED = line('Competed as a professional in any combat sport: not recorded.');
const FITNESS = line('Fitness membership logged for sparring: USA Boxing covers a fitness member injured while working out, not sparring.', MEM);
const STATUS_NOT_RECORDED = line('USA Boxing status: not recorded.');
// Overwatch Q9 A on #2309 (2026-12-02): athletes register "before they can participate in contact drills".
const NON_ATHLETE = line('Non-athlete membership logged for sparring: whether it covers sparring is not stated.',
  'USA Boxing Informational Guide, 28 Jul 2025, p.5', MEM);
/** Plan Q6 A: reasons a sparring entry cannot show, as standing lines, each with its source. */
export const ALSO_NOT_COVERED: readonly NoteLine[] = [
  line('A State or Tribal Commission event.', `${RB26}, Rule 1.6(4) note`, 'USA Boxing Sanction Manual, 29 Dec 2023, p.7', `${INS25}, p.4`),
  line('Anything outside a sanctioned event or organised practice under the direct supervision of a coach.', `${INS25}, pp.4-8`),
  line('Dental injury to a boxer with braces: the boxer waives dental cover.', `${RB26}, Rule 39.2`),
  line('Eye damage after LASIK.', `${RB26}, App. H 9b`),
];
const OWNER_RULE = 'PPBF owner rule (RULES section 9, 2026-10-24)';
const PAIRING_RULE = line('USA Boxing members spar only with USA Boxing members.', OWNER_RULE, 'USA Boxing Rule 1.2 (2026)');
// A professional on either side: no USA Boxing rule found (RF item 1; Rule 8.2(1)(c) bars only competing).
const PRO_PAIRING_RULES = [line('USA Boxing members spar only with USA Boxing members.', OWNER_RULE),
  line('No USA Boxing rule on an amateur sparring a professional was found.', `${RF}, item 1`)];

// ---------------------------------------------------------------------------
// Evaluation (pure)

type Unreadable = 'unreadable';
const UNREADABLE: Unreadable = 'unreadable';

export type MembershipFacts = Pick<UsabMembershipRow,
  'membership_type' | 'also_masters' | 'usab_status' | 'usab_expires_on' | 'competed_as_professional'>;

export interface SparringNoteFacts {
  /** The sparring day (YYYY-MM-DD). Age, physicals and expiry are read as of it; membership is as on file now. */
  day: string;
  athleteId: string;
  dob: string | Unreadable;
  /** null = no membership record. */
  membership: MembershipFacts | null | Unreadable;
  physicals: readonly PhysicalReadingRow[] | Unreadable;
  /** null = no partner named on the entry. */
  partner: { athleteId: string; membership: MembershipFacts | null | Unreadable } | null;
}

/**
 * A membership's standing on the day. Memberships run for a calendar year and expire on 31 December (RF: "valid for
 * one calendar year and expire on December 31"), so an active one with no expiry, or one for a later year, says
 * nothing about the day: not recorded, never member or not.
 */
type DayStanding = 'active' | 'not_active' | 'no_expiry' | 'later_year';
function standingOnDay(membership: MembershipFacts, day: string): DayStanding {
  if (membership.usab_status !== 'active') return 'not_active';
  if (membership.usab_expires_on === null) return 'no_expiry';
  if (day < `${membership.usab_expires_on.slice(0, 4)}-01-01`) return 'later_year';
  return day <= membership.usab_expires_on ? 'active' : 'not_active';
}
const DAY_NOT_RECORDED = {
  no_expiry: 'USA Boxing membership on file as active with no expiry date: its standing on the sparring day is not recorded.',
  later_year: 'USA Boxing membership on file is for a later calendar year than the sparring day: its standing that day is not recorded.',
} as const;

type Standing = 'member' | 'not_active' | 'professional' | 'not_recorded';
const STANDING_WORDS: Readonly<Record<Exclude<Standing, 'not_recorded'>, string>> = {
  member: 'USA Boxing member (active membership on file)',
  not_active: 'no active USA Boxing membership on file',
  professional: PROFESSIONAL,
};

/** For the pairing: an unrecorded membership (no record, no status, or no standing that day) is "not recorded". */
function standingOf(membership: MembershipFacts | null, day: string): Standing {
  if (membership?.competed_as_professional === 'yes') return 'professional';
  if (!membership || membership.usab_status === null) return 'not_recorded';
  const onDay = standingOnDay(membership, day);
  if (onDay === 'no_expiry' || onDay === 'later_year') return 'not_recorded';
  return onDay === 'active' ? 'member' : 'not_active';
}

/** The day `years` after `day`; 29 February falls to 28 February, as PostgreSQL's interval does. */
function yearsAfter(day: string, years: number): string {
  const [y, m, d] = day.split('-').map(Number);
  const lastOfMonth = new Date(Date.UTC(y + years, m, 0)).getUTCDate();
  return `${String(y + years).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(Math.min(d, lastOfMonth)).padStart(2, '0')}`;
}

/** The P12 reading as of the sparring day: a physical examined after it did not cover it. */
function readingOn(rows: readonly PhysicalReadingRow[], day: string) {
  return physicalReading(rows.filter((row) => row.exam_date <= day), day);
}

/** Which notes show for this entry's member, and which could not be checked. Never throws on well-formed facts. */
export function sparringNotes(facts: SparringNoteFacts): { notes: AppNote[]; unchecked: UncheckedNote[] } {
  const { day, membership, physicals, partner } = facts;
  const athleteId = facts.athleteId;
  const notes: AppNote[] = [];
  const unchecked: UncheckedNote[] = [];
  const show = (key: SparringNoteKey, lines: NoteLine[], extra: Partial<AppNote> = {}) => {
    notes.push({ key, athlete_id: athleteId, ...TEXT[key], lines, ...extra });
  };
  const skip = (key: SparringNoteKey, reason: UncheckedNote['reason'], detail: string) => {
    unchecked.push({ key, athlete_id: athleteId, reason, detail });
  };
  const age = facts.dob === UNREADABLE ? null : ageOnGymDay(facts.dob, day);
  const NO_DOB = 'Could not read this member\'s date of birth.';
  const NO_PHYSICALS = 'Could not read this member\'s physicals.';
  const NO_MEMBERSHIP = 'Could not read this member\'s USA Boxing membership.';

  // under_8_contact: from the actual date of birth (RF item 6).
  if (age === null) skip('under_8_contact', 'could_not_read', NO_DOB);
  else if (age < 8) show('under_8_contact', [UNDER_8]);

  // no_current_physical: 41 or older needs the Masters form (Rule 5.1(1)a); younger, either USA Boxing form
  // (which form a 35-40 declared Masters member uses is not found, RF section 5). A Commission physical never counts.
  if (age === null || physicals === UNREADABLE) {
    skip('no_current_physical', 'could_not_read', age === null ? NO_DOB : NO_PHYSICALS);
  } else {
    const reading = readingOn(physicals, day);
    const mastersOnly = age >= 41;
    const current = mastersOnly ? reading.usab_masters.current : reading.usab_athlete.current || reading.usab_masters.current;
    if (!current) {
      show('no_current_physical', [
        mastersOnly
          ? line('Looked for: a USA Boxing Masters physical (members 41 or older use the Masters form).', `${RB26}, Rule 5.1(1)a`)
          : line('Looked for: a USA Boxing athlete or Masters physical.'),
        ANNUAL,
      ]);
    }
  }

  // not_covered_usab.
  const onDay = membership === UNREADABLE ? null : membership ? standingOnDay(membership, day) : 'not_active';
  if (membership === UNREADABLE) {
    skip('not_covered_usab', 'could_not_read', NO_MEMBERSHIP);
  } else {
    // A day the membership on file cannot cover (Q8 A, OVERWATCH on #2309): the professional and fitness
    // reasons hold whatever the standing was, so they still show, with the unrecorded standing as a line.
    // With neither, the note is unchecked: never shown as fine, never silent.
    const lines: NoteLine[] = [];
    if (onDay === 'not_active') lines.push(NO_ACTIVE);
    if (membership && membership.usab_status === null) lines.push(STATUS_NOT_RECORDED);
    if (membership?.competed_as_professional === 'yes') lines.push(PRO_YES);
    if (membership?.membership_type === 'junior_fitness_non_contact' || membership?.membership_type === 'adult_fitness_non_contact') {
      lines.push(FITNESS);
    }
    if (onDay === 'active' && membership?.membership_type === 'non_athlete') lines.push(NON_ATHLETE);
    if (onDay === 'no_expiry' || onDay === 'later_year') {
      if (!lines.length) skip('not_covered_usab', 'not_recorded', DAY_NOT_RECORDED[onDay]);
      else lines.push(line(DAY_NOT_RECORDED[onDay]));
    }
    if (lines.length) {
      if (!membership || membership.competed_as_professional === 'unknown') lines.push(PRO_NOT_RECORDED);
      show('not_covered_usab', lines, { also_not_covered: ALSO_NOT_COVERED });
    }
  }

  // usab_pairing: fires only on known standings; any unrecorded side makes it unchecked.
  if (!partner) {
    skip('usab_pairing', 'not_recorded', 'No partner is named on this entry.');
  } else if (membership === UNREADABLE || partner.membership === UNREADABLE) {
    skip('usab_pairing', 'could_not_read', 'Could not read the USA Boxing membership of this member or the partner.');
  } else {
    const mine = standingOf(membership, day);
    const theirs = standingOf(partner.membership, day);
    if (mine === 'not_recorded' || theirs === 'not_recorded') {
      const who = [mine === 'not_recorded' ? 'this member' : '', theirs === 'not_recorded' ? 'the partner' : ''].filter(Boolean);
      skip('usab_pairing', 'not_recorded', `USA Boxing membership not recorded for ${who.join(' and ')}.`);
    } else if ((mine === 'member') !== (theirs === 'member')) {
      const rules = mine === 'professional' || theirs === 'professional' ? PRO_PAIRING_RULES : [PAIRING_RULE];
      show('usab_pairing', [line(`This member: ${STANDING_WORDS[mine]}.`), line(`Partner: ${STANDING_WORDS[theirs]}.`), ...rules]);
    }
  }

  // masters_check: over 40, or 35-40 declared Masters (a Masters membership, or also_masters).
  if (age === null) {
    skip('masters_check', 'could_not_read', NO_DOB);
  } else if (age >= 35) {
    const notRecorded = 'Whether this athlete member also holds a Masters membership is not recorded.';
    // true, false, or null = not recorded (an athlete row without also_masters).
    let holdsMasters: boolean | null = false;
    if (membership !== UNREADABLE && membership) {
      if (membership.membership_type === 'masters') holdsMasters = true;
      else if (membership.membership_type === 'athlete') holdsMasters = membership.also_masters;
    }
    if (membership === UNREADABLE) skip('masters_check', 'could_not_read', NO_MEMBERSHIP);
    else if (age <= 40 && holdsMasters === null) skip('masters_check', 'not_recorded', notRecorded);
    else if (age >= 41 || holdsMasters) {
      if (physicals === UNREADABLE) {
        skip('masters_check', 'could_not_read', NO_PHYSICALS);
      } else {
        const masters = readingOn(physicals, day).usab_masters;
        // The latest EKG on or before the day: one dated after it neither counts nor hides an older one.
        const ekgOn = physicalReading(physicals.filter((row) => row.ekg_on !== null && row.ekg_on <= day), day).usab_masters.ekg_on;
        const ekgCurrent = ekgOn !== null && day < yearsAfter(ekgOn, 5);
        const lines: NoteLine[] = [];
        if (age >= 41 && holdsMasters === false) {
          lines.push(line('No USA Boxing Masters membership on file (members over 40 register as Masters).', MEM));
        }
        if (!masters.current) lines.push(line('No USA Boxing Masters physical within 12 months on file.', ANNUAL.sources[0]));
        if (age >= 45 && !ekgCurrent) {
          lines.push(line('Age 45 or over with no graded exercise EKG within 5 years on file.', `${RB26}, App. H 8a`));
        }
        if (lines.length) {
          if (holdsMasters === null) lines.push(line('Masters membership: not recorded.'));
          show('masters_check', lines);
        } else if (holdsMasters === null) {
          skip('masters_check', 'not_recorded', notRecorded);
        }
      }
    }
  }

  return { notes, unchecked };
}

// ---------------------------------------------------------------------------
// Reading the facts, and recording the showings. Nothing here throws.

function logFailure(event: string, error: unknown): void {
  console.error({ event, name: error instanceof Error ? error.name : 'unknown', code: (error as { code?: unknown } | null)?.code ?? null });
}

/** A read for a note: a migration not yet applied, or any failure, reads as unreadable -- never as none. */
async function readOr<T>(event: string, read: () => Promise<T | 'not_applied'>): Promise<T | Unreadable> {
  try {
    const value = await read();
    return value === 'not_applied' ? UNREADABLE : value;
  } catch (error) {
    logFailure(event, error);
    return UNREADABLE;
  }
}

async function readDob(organizationId: string, athleteId: string): Promise<string> {
  const row = await queryOne<{ dob: string }>(
    `select to_char(a.dob, 'YYYY-MM-DD') as dob from pilot.athletes a
      where a.organization_id = $1 and a.athlete_id = $2 and a.deleted_at is null`,
    [organizationId, athleteId],
  );
  if (!row) throw new Error('APP_NOTES_MEMBER_NOT_FOUND');
  return row.dob;
}

/** The staff saves that hand a member sparring-level work (app-note-events migration: the source kinds). */
export type AssignmentSourceKind = 'drill_assignment' | 'workout_issue';

interface ShowingContext {
  organizationId: string;
  shownToAccountId: string;
  sourceKind: 'sparring_exposure' | 'sparring_incident' | AssignmentSourceKind | 'session_run';
  sourceId: string;
}

// PK-01 in one statement: full unless a full showing of this key for this
// member was recorded in the rolling 7 days before. The table's guard stamps
// shown_at by the database's clock.
const RECORD_SQL = `
  insert into pilot.app_note_events
    (organization_id, event_id, note_key, athlete_id, source_kind, source_id, display, shown_to_account_id)
  select $1, $2::uuid, $3, $4, $5, $6,
         case when exists (select 1 from pilot.app_note_events prior
                            where prior.organization_id = $1 and prior.athlete_id = $4 and prior.note_key = $3
                              and prior.display = 'full' and prior.shown_at > clock_timestamp() - interval '7 days')
              then 'badge' else 'full' end,
         $7
  returning display`;

/**
 * Records each showing under its own savepoint, so a table not applied yet (or
 * any refused row) leaves that note unrecorded and shown in full, and the
 * others still record. Never throws.
 */
export async function recordShowings<T extends { key: AppNoteKey; athlete_id: string }>(
  context: ShowingContext,
  notes: readonly T[],
): Promise<Array<T & Showing>> {
  const unrecorded = (note: T): T & Showing => ({ ...note, display: 'full', event_id: null });
  if (!notes.length) return [];
  try {
    return await withTransaction(async (client) => {
      // Bounded waits (libraryRightsApply.ts precedent): a locked or slow table leaves the notes unrecorded, in full.
      await client.query(`set local lock_timeout = '2s'`);
      await client.query(`set local statement_timeout = '5s'`);
      const shown: Array<T & Showing> = [];
      for (const note of notes) {
        const eventId = randomUUID();
        await client.query('SAVEPOINT app_note_showing');
        try {
          const result = await client.query<{ display: 'full' | 'badge' }>(RECORD_SQL, [context.organizationId, eventId, note.key,
            note.athlete_id, context.sourceKind, context.sourceId, context.shownToAccountId]);
          await client.query('RELEASE SAVEPOINT app_note_showing');
          shown.push({ ...note, display: result.rows[0]?.display ?? 'full', event_id: result.rows[0] ? eventId : null });
        } catch (error) {
          await client.query('ROLLBACK TO SAVEPOINT app_note_showing');
          logFailure('app-note-showing-not-recorded', error);
          shown.push(unrecorded(note));
        }
      }
      return shown;
    });
  } catch (error) {
    logFailure('app-note-showings-not-recorded', error);
    return notes.map(unrecorded);
  }
}

/**
 * A resend's showings, writing nothing. Each note takes the showing already
 * recorded for this member, key and source (its display and event id, so "seen"
 * still taps the same row); a note with none shows in full and unrecorded, as
 * one that could not be recorded does. A deleted member's showings are not read
 * (deletion scope B). Never throws: a failed read leaves every note unrecorded,
 * in full.
 */
async function recordedShowings<T extends { key: AppNoteKey; athlete_id: string }>(
  context: ShowingContext,
  notes: readonly T[],
): Promise<Array<T & Showing>> {
  const unrecorded = (note: T): T & Showing => ({ ...note, display: 'full', event_id: null });
  if (!notes.length) return [];
  try {
    const rows = await query<{ event_id: string; note_key: string; athlete_id: string; display: 'full' | 'badge' }>(
      `select e.event_id::text as event_id, e.note_key, e.athlete_id, e.display
         from pilot.app_note_events e
        where e.organization_id = $1 and e.source_kind = $2 and e.source_id = $3
          and e.athlete_id = any($4::text[])
          and ${athleteNotDeletedSql('e')}
        order by e.shown_at, e.event_id`,
      [context.organizationId, context.sourceKind, context.sourceId, [...new Set(notes.map((note) => note.athlete_id))]],
    );
    const first = new Map<string, Showing>();
    for (const row of rows) {
      const at = `${row.athlete_id}\u0000${row.note_key}`;
      if (!first.has(at)) first.set(at, { display: row.display, event_id: row.event_id });
    }
    return notes.map((note) => {
      const shown = first.get(`${note.athlete_id}\u0000${note.key}`);
      return shown ? { ...note, ...shown } : unrecorded(note);
    });
  } catch (error) {
    logFailure('app-note-showings-not-read', error);
    return notes.map(unrecorded);
  }
}

/**
 * One member's five sparring notes, evaluated on `day` and recorded under the
 * save they rode on (or, on a resend, matched to the showings recorded then:
 * recordedShowings). The partner, when one is named, enters the pairing note
 * only. Never throws: a failure lists every note unchecked.
 */
async function memberSparringNotes(input: {
  organizationId: string;
  shownToAccountId: string;
  athleteId: string;
  partnerId: string | null;
  day: string;
  source: { kind: ShowingContext['sourceKind']; id: string };
  replay?: boolean;
  /**
   * false: shown again for a save answered as a replay, not recorded again (lane SAVEFAIL-P3, Q2 A):
   * in full, with no showing id, nothing read back. Unlike `replay`, which reads back the showings recorded then.
   */
  record?: boolean;
}): Promise<SparringNotesResult> {
  const { organizationId, athleteId, partnerId } = input;
  try {
    const [dob, membership, physicals, partnerMembership] = await Promise.all([
      readOr('app-notes-dob-read-failed', () => readDob(organizationId, athleteId)),
      readOr('app-notes-membership-read-failed', () => readMembershipIfApplied(organizationId, athleteId)),
      readOr('app-notes-physicals-read-failed', () => listPhysicalsIfApplied(organizationId, athleteId)),
      partnerId ? readOr('app-notes-partner-read-failed', () => readMembershipIfApplied(organizationId, partnerId)) : UNREADABLE,
    ]);
    const evaluated = sparringNotes({
      day: input.day,
      athleteId,
      dob,
      membership,
      physicals,
      partner: partnerId ? { athleteId: partnerId, membership: partnerMembership } : null,
    });
    const context = { organizationId, shownToAccountId: input.shownToAccountId, sourceKind: input.source.kind, sourceId: input.source.id };
    const notes = input.replay
      ? await recordedShowings(context, evaluated.notes)
      : input.record === false
        ? evaluated.notes.map((note) => ({ ...note, display: 'full' as const, event_id: null }))
        : await recordShowings(context, evaluated.notes);
    return { notes, unchecked: evaluated.unchecked };
  } catch (error) {
    logFailure('app-notes-evaluation-failed', error);
    return {
      notes: [],
      unchecked: SPARRING_NOTE_KEYS.map((key) => ({ key, athlete_id: athleteId, reason: 'could_not_read' as const, detail: 'The notes could not be checked.' })),
    };
  }
}

/**
 * The notes on a coach Sparring Exposure save, after it committed: evaluated
 * for the entry's member (the partner for the pairing only) and recorded.
 * Never throws.
 */
export async function sparringExposureNotes(input: {
  organizationId: string;
  shownToAccountId: string;
  exposure: Pick<SparringExposureRow, 'exposure_id' | 'athlete_id' | 'partner_athlete_id'>;
  /** The entry's day (sparringExposureDay: session_date, else the linked activity's), else the gym's today. */
  day: string;
  /** false for a save answered as a replay: the notes are shown again, not recorded again. */
  record?: boolean;
}): Promise<SparringNotesResult> {
  const { exposure } = input;
  return memberSparringNotes({
    organizationId: input.organizationId,
    shownToAccountId: input.shownToAccountId,
    athleteId: exposure.athlete_id,
    partnerId: exposure.partner_athlete_id,
    day: input.day,
    source: { kind: 'sparring_exposure', id: exposure.exposure_id },
    record: input.record,
  });
}

/**
 * The notes on a staff save that handed members sparring-level work (lane
 * BB2-FU, FU-6; plan PR #2379, OVERWATCH Q2 A), after it committed: each
 * member's five notes, recorded under that member's own assignment or workout
 * issue. The caller decides the save is at sparring level, the same reading
 * P22 gates on (D-Q01: notes are for sparring). No partner is named on an
 * assignment, so the pairing note is listed as not recorded for each member.
 * Members are evaluated one after another, so a group card holds one member's
 * reads at a time (three, in parallel), however many members it reached.
 * Never throws.
 */
export async function assignmentNotes(input: {
  organizationId: string;
  shownToAccountId: string;
  kind: AssignmentSourceKind;
  /** The gym day the notes are judged on: the save's own day (an assignment has none, so today). */
  day: string;
  members: ReadonlyArray<{ athleteId: string; sourceId: string }>;
}): Promise<SparringNotesResult> {
  const result: SparringNotesResult = { notes: [], unchecked: [] };
  for (const member of input.members) {
    const one = await memberSparringNotes({
      organizationId: input.organizationId,
      shownToAccountId: input.shownToAccountId,
      athleteId: member.athleteId,
      partnerId: null,
      day: input.day,
      source: { kind: input.kind, id: member.sourceId },
    });
    result.notes.push(...one.notes);
    result.unchecked.push(...one.unchecked);
  }
  return result;
}

/**
 * A route's `app_notes` for a save that handed members work (FU-6), after the
 * save committed. `isSparringLevel` reads whether the work is at sparring level
 * the way P22 gates that save. Notes are judged on the gym's today, the day P22
 * checks an assignment on.
 *   - undefined: below sparring, or nobody was issued anything. No notes
 *     (D-Q01), and the route's answer stays exactly as it was.
 *   - null: whether it is at sparring level could not be read. The screen says
 *     the notes could not be checked; never "no notes".
 * Never throws.
 */
export async function notesForAssignedWork(input: {
  organizationId: string;
  shownToAccountId: string;
  kind: AssignmentSourceKind;
  members: ReadonlyArray<{ athleteId: string; sourceId: string }>;
  isSparringLevel: () => Promise<boolean>;
}): Promise<SparringNotesResult | null | undefined> {
  if (!input.members.length) return undefined;
  let sparring: boolean;
  try {
    sparring = await input.isSparringLevel();
  } catch (error) {
    logFailure('app-notes-contact-level-read-failed', error);
    return null;
  }
  if (!sparring) return undefined;
  try {
    return await assignmentNotes({
      organizationId: input.organizationId,
      shownToAccountId: input.shownToAccountId,
      kind: input.kind,
      day: gymToday(),
      members: input.members,
    });
  } catch (error) {
    logFailure('app-notes-assigned-work-failed', error);
    return null;
  }
}

async function liveMembersShownHere(
  organizationId: string,
  runId: string,
  athleteIds: readonly string[],
): Promise<{ live: string[]; shownHere: Set<string> }> {
  // Which of these members are not deleted (deletion scope B), and which already have a showing
  // recorded under this run: none on a first finish, the ones the first answer showed on a resend.
  const rows = await query<{ athlete_id: string; shown_here: boolean }>(
    `select a.athlete_id,
            exists (select 1 from pilot.app_note_events e
                     where e.organization_id = a.organization_id and e.athlete_id = a.athlete_id
                       and e.source_kind = 'session_run' and e.source_id = $3) as shown_here
       from pilot.athletes a
      where a.organization_id = $1 and a.athlete_id = any($2::text[]) and a.deleted_at is null`,
    [organizationId, [...athleteIds], runId],
  );
  const found = new Set(rows.map((row) => row.athlete_id));
  return {
    live: athleteIds.filter((id) => found.has(id)),
    shownHere: new Set(rows.filter((row) => row.shown_here).map((row) => row.athlete_id)),
  };
}

/**
 * The notes on End session's finish (lane SP14, SP-14; plan PR #2410 section 5),
 * after the finish committed: for each member whose level saved at a sparring
 * level (controlled_sparring or open_sparring, the levels P22 gates) with no
 * sparring segment on the session's day, their five notes, recorded under the
 * run (source session_run, the run id). A member with a segment that day had
 * them at that save. No partner is named on a session, so the pairing note is
 * listed as not recorded. Judged on the session's gym day (its start's), the
 * day P22 checked the levels on.
 *   - undefined: nobody saved at a sparring level. No notes (D-Q01), and the
 *     finish's answer carries none.
 *   - null: the members, or whether they had a segment that day, could not be
 *     read. The screen says the notes could not be checked; never "no notes".
 * A resend of a finish that landed (`replay`) writes nothing. It shows again
 * the notes this run recorded (recordedShowings), each with its display and
 * event id. A member this run already recorded a showing for keeps their notes
 * even if a segment was saved for that day since, because they may never have
 * seen the first answer (the usual reason for a resend). The notes are
 * evaluated again on the same day: a recorded note whose facts no longer hold
 * is left out, because its on-file lines can only be read as they are now, and
 * a note with no recorded showing shows in full, unrecorded.
 * A member deleted since the save has no notes (deletion scope B).
 * Never throws.
 */
export async function sessionRunNotes(input: {
  organizationId: string;
  shownToAccountId: string;
  runId: string;
  /** The run's start; null reads as the gym's today. */
  startedAt: string | Date | null;
  /** The members whose level saved, with that level (the finish's contact_levels.saved). */
  saved: ReadonlyArray<{ athlete_id: string; contact_level: string }>;
  replay: boolean;
}): Promise<SparringNotesResult | null | undefined> {
  const sparring = input.saved.filter((member) => isGatedContactLevel(member.contact_level)).map((member) => member.athlete_id);
  if (!sparring.length) return undefined;
  try {
    const day = input.startedAt ? gymDayOf(input.startedAt) : gymToday();
    const { live, shownHere } = await liveMembersShownHere(input.organizationId, input.runId, sparring);
    const withSegment = await membersWithSparringOn(input.organizationId, live.filter((id) => !shownHere.has(id)), day);
    const result: SparringNotesResult = { notes: [], unchecked: [] };
    for (const athleteId of live) {
      if (withSegment.has(athleteId)) continue;
      const one = await memberSparringNotes({
        organizationId: input.organizationId,
        shownToAccountId: input.shownToAccountId,
        athleteId,
        partnerId: null,
        day,
        source: { kind: 'session_run', id: input.runId },
        replay: input.replay,
      });
      result.notes.push(...one.notes);
      result.unchecked.push(...one.unchecked);
    }
    return result;
  } catch (error) {
    logFailure('app-notes-session-run-failed', error);
    return null;
  }
}

/**
 * P20's notes on a sparring-incident save (usab_incident_report on H2-H4,
 * concussion_information on H3), each recorded once, against the hurt member
 * (PK-01 counts per member): the partner when involved is 'partner' and the
 * partner is a member on file; otherwise ('athlete', 'both', or a partner with
 * no member id) the segment's member. Never throws.
 */
export async function sparringIncidentNotes(input: {
  organizationId: string;
  shownToAccountId: string;
  incident: { incident_id: string; athlete_id: string; partner_athlete_id: string | null; involved: Involved; incident_type: IncidentType };
}): Promise<Array<IncidentNote & { athlete_id: string } & Showing>> {
  const { incident } = input;
  const hurt = incident.involved === 'partner' && incident.partner_athlete_id ? incident.partner_athlete_id : incident.athlete_id;
  const notes = notesForIncident(incident.incident_type).map((note) => ({ ...note, athlete_id: hurt }));
  return recordShowings(
    { organizationId: input.organizationId, shownToAccountId: input.shownToAccountId, sourceKind: 'sparring_incident', sourceId: incident.incident_id },
    notes,
  );
}

// ---------------------------------------------------------------------------
// The one-tap "seen": who and when, set once, no reason.

export interface NoteEventRow {
  event_id: string;
  note_key: AppNoteKey;
  athlete_id: string;
  source_kind: string;
  source_id: string;
  display: 'full' | 'badge';
  shown_at: string;
  shown_to_account_id: string;
  seen_by_account_id: string | null;
  seen_at: string | null;
}

const ISO_UTC = `'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'`;
const EVENT_SQL = `
  select e.event_id::text as event_id, e.note_key, e.athlete_id, e.source_kind, e.source_id, e.display,
         to_char(e.shown_at at time zone 'UTC', ${ISO_UTC}) as shown_at, e.shown_to_account_id,
         e.seen_by_account_id, to_char(e.seen_at at time zone 'UTC', ${ISO_UTC}) as seen_at
    from pilot.app_note_events e`;

/** One showing in this gym, or null: none, a deleted member's, or the table not applied yet. */
export async function getNoteEvent(organizationId: string, eventId: string): Promise<NoteEventRow | null> {
  try {
    return await queryOne<NoteEventRow>(
      `${EVENT_SQL} where e.organization_id = $1 and e.event_id = $2::uuid and ${athleteNotDeletedSql('e')}`,
      [organizationId, eventId],
    );
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === '42P01') return null;
    throw error;
  }
}

/**
 * The tap. The table's guard stamps seen_at and refuses a second change; a
 * showing already seen is a conflict. Null when the showing is gone.
 */
export async function markNoteSeen(input: { organizationId: string; eventId: string; accountId: string }): Promise<NoteEventRow | null> {
  const updated = await queryOne<{ event_id: string }>(
    `update pilot.app_note_events e set seen_by_account_id = $3
      where e.organization_id = $1 and e.event_id = $2::uuid and e.seen_by_account_id is null and ${athleteNotDeletedSql('e')}
      returning e.event_id::text as event_id`,
    [input.organizationId, input.eventId, input.accountId],
  );
  const row = await getNoteEvent(input.organizationId, input.eventId);
  if (!row) return null;
  if (!updated) throw new ConflictError('This note is already marked seen.', 'APP_NOTE_ALREADY_SEEN');
  return row;
}
