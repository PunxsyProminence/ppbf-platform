import { isOrganizationAdminRole } from './access';
import { countCompletedSessions } from './achievements';
import type { PilotRole } from './contracts';
import { isSystemCheckInNote } from '../../shared/sessionNoteSemantics';

import { query, queryOne } from './db';
import { familyGapDescription, getFamilyGapReaders } from './progressionSuggestions';

export const PASSBOOK_ATTENDANCE_STATUSES = ['present', 'late', 'absent'] as const;
export const PASSBOOK_GYM_STATUSES = ['active', 'training', 'inactive'] as const;

/* ---------------------------------------------------------------------------
 * WHO MAY READ WHICH pilot.coach_observations ROW OUT OF THIS BOOK
 *
 * pilot.coach_observations is a SHARED free-text table. `note_type` is plain
 * `text not null` (infra/azure/pilot_slice_postgres.sql:443) with no check
 * constraint, no default and no enum, so it is a label the writer chooses,
 * not a type the database enforces. Several different writers file into it,
 * and one of them is not a coach at all:
 *
 *   home_barrier            app/api/pilot/parent/barrier-report/route.ts --
 *   transportation_barrier    written by a GUARDIAN (role 'parent'), about the
 *                             household. That route's own header describes the
 *                             content as "no ride, an unsafe walk, a barrier at
 *                             home". coach_account_id holds the REPORTING
 *                             GUARDIAN's account id, not a coach's.
 *   parent_message          app/coach/decision-loop's Message Home panel via
 *                             intake/domain-upsert -- a coach/admin message
 *                             ADDRESSED TO THE GUARDIAN, delivered on
 *                             /api/pilot/parent/messages.
 *   behavior_standard       app/coach/decision-loop's Behavior Note panel via
 *                             intake/domain-upsert -- a staff conduct record
 *                             about a minor, capture-only by design.
 *   coach_observation       intake/domain-upsert's default note_type for
 *                             entity_type 'coach_note' -- the coaching note
 *                             about this athlete's own training.
 *   intake_observation      app/api/pilot/intake/review-action's default when
 *                             an intake case is promoted.
 *   onboarding_observation  the label scripts/pilot-shadow-intake-gate.mjs
 *                             sends through that same promotion path.
 *
 * This book is reachable by the ATHLETE THEMSELVES and by EVERY LINKED
 * GUARDIAN -- assertActorCanAccessAthlete (access.ts) admits both -- so
 * reading the table unfiltered handed a child their guardian's account of
 * their own home. That is the defect these lists close.
 *
 * The precedent is already in this repository, one module over: intake.ts's
 * listParentMessages filters to `note_type = 'parent_message'` and its
 * BARRIER_NOTE_TYPES is a closed set, both for the stated reason that such a
 * surface "must never surface a behavior note or a parent message filed under
 * the same table". Same table, same hazard, same answer.
 *
 * ALLOW-LIST, NOT DENY-LIST, and that is load-bearing rather than stylistic:
 * intake/domain-upsert stores `asString(body.payload.note_type,
 * 'coach_observation')` -- ANY free-text label an organization_admin or coach
 * sends -- and review-action stores any label carried in the promotion
 * payload. The set of values that can exist is therefore OPEN. A deny-list
 * cannot enumerate an open set; it admits the next label somebody invents,
 * which is how a guardian's barrier note reached a child to begin with.
 *
 * COST, STATED HERE RATHER THAN DISCOVERED LATER: a note filed under a label
 * that is on none of the lists below appears in NO passbook, including the
 * authoring coach's. The row is not deleted and the staff surfaces that read
 * this table directly are unaffected -- it is this book that stays silent.
 * Adding a note_type is therefore a two-part act: write it, and decide here
 * who may read it.
 *
 * Matching is exact and case-sensitive, matching the intake.ts precedent. A
 * case variant such as 'Home_Barrier' falls off every list, which fails
 * closed rather than open. An empty-string note_type is storable (`not null`
 * does not forbid '') and is likewise on no list: an unlabelled note has no
 * decided audience.
 *
 * NULLABILITY: checked, and it does not apply. `note_type text not null` is
 * that column's ONLY definition anywhere under infra/azure -- no later
 * migration adds, drops or relaxes it. There is no legacy NULL population for
 * an allow-list to strand.
 * ------------------------------------------------------------------------- */

/**
 * What the ATHLETE may read in their own book.
 *
 * INCLUDED -- coach_observation: the coach's note about this athlete's own
 * training, from this athlete's own coach. Author, subject and intended
 * reader all sit inside the coaching relationship. This is what a passbook
 * corner is for.
 *
 * EXCLUDED -- home_barrier, transportation_barrier: guardian-authored, about
 * the household, filed TO the coach. A child must not read their guardian's
 * account of their home. This is the defect being fixed.
 *
 * EXCLUDED -- parent_message: written to the guardian, not to the athlete. A
 * coach writing "can we talk about how he's doing" has not written to the
 * child. Mirror image of listParentMessages' own filter.
 *
 * EXCLUDED -- behavior_standard: a conduct record about a minor, held by
 * staff. The decision-loop writer files every conduct note under this ONE
 * generic label on purpose, because naming categories is the gym's own
 * coaching-philosophy decision -- which means there is no way to show a child
 * the encouraging ones without also showing them the rest, unmediated and
 * with no coach in the room. Publishing conduct notes to the athlete is a
 * product decision for the owner, not a filter default.
 *
 * EXCLUDED -- intake_observation, onboarding_observation: free text promoted
 * out of an intake packet, alongside that packet's medical, waiver and
 * emergency-contact blocks. Nothing constrains it to training content.
 */
export const PASSBOOK_ATHLETE_NOTE_TYPES: readonly string[] = ['coach_observation'];

/**
 * What a LINKED GUARDIAN may read.
 *
 * INCLUDED -- coach_observation: the coaching record about their child.
 *
 * INCLUDED -- parent_message: they are the addressee. It already reaches them
 * on /api/pilot/parent/messages, so keeping it discloses nothing they are not
 * already entitled to, and dropping it would be an unrelated product change
 * riding along on a security fix.
 *
 * EXCLUDED -- home_barrier, transportation_barrier. This is the deliberate
 * call on "should a guardian see their own barrier report back", and the
 * answer is no THROUGH THIS SURFACE, for a structural reason rather than a
 * privacy one: this book is keyed on the ATHLETE, so "the guardian" here is
 * EVERY guardian linked to that athlete, not the one who wrote the report.
 * Admitting these types would show guardian B what guardian A filed -- and
 * the family most likely to file "a barrier at home" is exactly the family
 * where that is not safe. A real read-back ("we received your report") needs
 * an author-scoped reader, `coach_account_id = actor.accountId`, which is a
 * NEW capability rather than a narrowing of this one. ParentHub's "Sent to
 * your child's coach" promise is legitimate and still unbuilt; the safe
 * default until it is built is not to widen.
 *
 * EXCLUDED -- behavior_standard: same single-generic-label problem as for the
 * athlete. A coach who knows every conduct note is published to the family
 * writes fewer of them, and that costs the safeguarding record more than the
 * disclosure gains. Turning this on is an owner decision.
 *
 * EXCLUDED -- intake_observation, onboarding_observation: staff notes taken
 * during case review, not correspondence with the family.
 */
export const PASSBOOK_GUARDIAN_NOTE_TYPES: readonly string[] = [
  'coach_observation',
  'parent_message',
];

/**
 * What STAFF -- coach, organization_admin, and its legacy 'admin' alias --
 * may read: every note_type a writer in this codebase actually produces.
 *
 * None of this is new disclosure. Each type is already reachable by exactly
 * this audience through a purpose-built surface gated the same way: the
 * barrier types via /api/pilot/coach/barrier-reports (DECISION_LOOP_ROLES =
 * coach + organization_admin + admin, then assertActorCanAccessAthlete per
 * athlete -- the same per-athlete gate the passbook route runs);
 * parent_message and behavior_standard are what these accounts wrote; the
 * intake types come out of the review they performed; athlete_message (FC-06)
 * staff already read through /api/pilot/coach/athlete-messages. Excluding them
 * would hide a coach's own record from the coach without protecting anybody.
 *
 * floor_observation is deliberately absent: it appears only as a fixture
 * payload in app/api/pilot/intake/domain-upsert/route.test.ts, no product
 * path writes it, and promoting a test fixture into a product allow-list
 * would be inventing surface.
 */
export const PASSBOOK_STAFF_NOTE_TYPES: readonly string[] = [
  'coach_observation',
  'intake_observation',
  'onboarding_observation',
  'behavior_standard',
  'parent_message',
  'athlete_message',
  'home_barrier',
  'transportation_barrier',
];

/**
 * The note_types one reader may see, by role. Anything else -- board,
 * platform_owner, volunteer, staff, or a role added later -- resolves to the
 * empty list and therefore to no observations at all. The route's requireRole
 * refuses most of those today; resolving them to nothing here keeps a later
 * widening of that gate from silently widening this disclosure with it.
 */
export function passbookObservationNoteTypes(viewerRole: PilotRole): readonly string[] {
  if (viewerRole === 'athlete') return PASSBOOK_ATHLETE_NOTE_TYPES;
  if (viewerRole === 'parent') return PASSBOOK_GUARDIAN_NOTE_TYPES;
  if (viewerRole === 'coach' || isOrganizationAdminRole(viewerRole)) return PASSBOOK_STAFF_NOTE_TYPES;
  return [];
}

export type PassbookAttendanceStatus = (typeof PASSBOOK_ATTENDANCE_STATUSES)[number];
export type PassbookAttendanceStampCode = 'PRESENT' | 'LATE' | 'ABSENT';
export type PassbookGymStatus = (typeof PASSBOOK_GYM_STATUSES)[number];

interface AthleteRow {
  organization_id: string;
  athlete_id: string;
  full_name: string;
  dob: string;
  weight_class: string;
  gym_status: string;
  active_flag: boolean;
  coach_id: string;
  created_at: string;
}

interface SessionRow {
  organization_id: string;
  session_id: string;
  date: string;
  // Nullable since pilot_slice_postgres_session_rpe_semantics_migration.sql.
  // The passbook passes the value through untouched, so null reaches the
  // reader as null and is theirs to render as "not recorded"; the type is what
  // stops a consumer doing arithmetic on it as though a number were promised.
  rpe: number | null;
  notes: string;
  completed_flag: boolean;
}

interface AttendanceRow {
  organization_id: string;
  attendance_id: string;
  attendance_date: string;
  status: string;
  notes: string;
}

interface ReconciledAttendanceRow {
  organization_id: string;
  attendance_date: string;
  status: string;
  source: string;
}

interface LegacyAttendanceRow {
  organization_id: string;
  attendance_date: string;
  status: string;
  notes?: string;
}

interface ReadinessRow {
  organization_id: string;
  readiness_id: string;
  score: number;
  category: string;
  measured_at: string;
}

interface GoalRow {
  organization_id: string;
  goal_id: string;
  title: string;
  target_date: string;
  metric: string;
  status: string;
}

interface CoachObservationRow {
  organization_id: string;
  note_id: string;
  coach_account_id: string;
  note_type: string;
  note_text: string;
  created_at: string;
}

interface GuardianRow {
  organization_id: string;
  /** Selected for staff only (#1558): `par-` plus an email-shaped account id.
   *  Absent from the row a family reader's query returns. */
  parent_id: string;
  full_name: string;
  relationship_to_athlete: string;
}

/** A guardian on the corner page. Staff read the record id and the name; the
 *  athlete reads their own guardians by name with no id; any other reader
 *  learns only that a guardian exists and the relationship. */
export type PassbookGuardian =
  | { parent_id: string; full_name: string; relationship_to_athlete: string }
  | { full_name: string; relationship_to_athlete: string }
  | { relationship_to_athlete: string };

interface ProgressionGapRow {
  organization_id: string;
  gap_id: string;
  gap_type: string;
  gap_description: string;
  severity: string;
  detected_from: string;
  // Read only to word the gap for a family reader; never sent.
  detection_data?: Record<string, unknown> | null;
  status: string;
  created_at: string;
}

export interface PassbookAttendanceEntry extends Omit<AttendanceRow, 'organization_id' | 'notes'> {
  // Absent, not null, for a family reader. `notes: null` would say "there is
  // no note on this session", which is a different fact from "there is one
  // and it is not yours to read" -- and the first is a lie whenever the
  // second is true. The key simply does not appear.
  notes?: string;
  canonical_status: PassbookAttendanceStatus | null;
  stamp_code: PassbookAttendanceStampCode | null;
  domain_status: 'canonical' | 'unsupported';
}

export interface PassbookSessionEntry extends Omit<SessionRow, 'organization_id' | 'notes'> {
  // Absent, not null, for a reader this text is not addressed to -- the same
  // distinction attendance already draws. `notes: null` would assert "no note
  // was written on this session", which is a different fact from "one was and
  // it is not yours to read", and the first is a lie whenever the second is
  // true. For a linked guardian the key simply does not appear.
  notes?: string;
}

export interface AthletePassbook {
  athlete: Omit<AthleteRow, 'organization_id' | 'coach_id'> & {
    coach_id?: string;
    canonical_gym_status: PassbookGymStatus | null;
    gym_status_domain: 'canonical' | 'unsupported';
  };
  pages: {
    attendance: PassbookAttendanceEntry[];
    sessions: PassbookSessionEntry[];
    readiness: Array<Omit<ReadinessRow, 'organization_id'>>;
    goals: Array<Omit<GoalRow, 'organization_id'>>;
    corner: {
      coach: { account_id?: string };
      guardians: PassbookGuardian[];
      observations: Array<
        Omit<CoachObservationRow, 'organization_id' | 'coach_account_id'> & { coach_account_id?: string }
      >;
    };
    // detected_from is an internal rule name: staff readers only (OD-2026-10-08-003 R4).
    progression_gaps: Array<Omit<ProgressionGapRow, 'organization_id' | 'detected_from'> & { detected_from?: string }>;
  };
  status_domains: {
    attendance: {
      canonical_values: readonly PassbookAttendanceStatus[];
      unsupported_values: string[];
    };
    gym_status: {
      canonical_values: readonly PassbookGymStatus[];
      unsupported_value: string | null;
      note: string;
    };
  };
}

interface CoachPassbookGapQueueRow extends ProgressionGapRow {
  athlete_id: string;
  athlete_name: string;
  coach_id: string;
  last_attended_on: string | null;
  recorded_absences_since_last_visit: number;
}

export type CoachPassbookGapQueueItem = Omit<CoachPassbookGapQueueRow, 'organization_id'>;

function normalizeAttendanceStatus(rawStatus: string): PassbookAttendanceStatus | null {
  const normalized = rawStatus.trim().toLowerCase();
  return PASSBOOK_ATTENDANCE_STATUSES.includes(normalized as PassbookAttendanceStatus)
    ? normalized as PassbookAttendanceStatus
    : null;
}

function attendanceStampCode(status: PassbookAttendanceStatus | null): PassbookAttendanceStampCode | null {
  return status ? status.toUpperCase() as PassbookAttendanceStampCode : null;
}

function mapSession(row: SessionRow, notesReader: boolean): PassbookSessionEntry {
  // Second gate on a rule the SQL above already applies, in the shape this
  // module already uses for attendance: the query is what keeps the column
  // off the wire, this is what keeps the guarantee independent of the query
  // text staying correct.
  //
  // System text is dropped for EVERY reader, including the athlete whose
  // session it is. "No athlete note provided at check-in." and the historical
  // "Auto check-in readiness GREEN" were written by the check-in form, not by
  // a person, and reading either back as somebody's own words is the thing
  // isSystemCheckInNote exists to stop.
  //
  // A BLANK note is NOT dropped here, deliberately, and this is the one place
  // that differs from the coach read. There, the shape is { note: string |
  // null } and an empty note becomes null, which says exactly what it means.
  // Here the only way to express "nothing" is to omit the key -- and omission
  // already carries a different meaning in this book: "not in your audience".
  // Collapsing an empty note into that would tell a guardian and an athlete
  // the same thing for two different reasons. So an in-audience reader is
  // handed the empty string and decides how to render it.
  const stored = typeof row.notes === 'string' ? row.notes : '';
  const human = notesReader && !isSystemCheckInNote(stored);
  return {
    session_id: row.session_id,
    date: row.date,
    rpe: row.rpe,
    ...(human ? { notes: stored } : {}),
    completed_flag: row.completed_flag,
  };
}

function mapAttendance(row: AttendanceRow, staffReader: boolean): PassbookAttendanceEntry {
  const canonicalStatus = normalizeAttendanceStatus(row.status);
  return {
    attendance_id: row.attendance_id,
    attendance_date: row.attendance_date,
    status: row.status,
    // Second gate on a rule the SQL above already applies, in the shape this
    // module already uses for note_type: the query is what keeps the column
    // off the wire, this is what keeps the guarantee independent of the query
    // text staying correct.
    ...(staffReader ? { notes: row.notes } : {}),
    canonical_status: canonicalStatus,
    stamp_code: attendanceStampCode(canonicalStatus),
    domain_status: canonicalStatus ? 'canonical' : 'unsupported',
  };
}

function belongsToOrganization(row: { organization_id: string }, organizationId: string): boolean {
  return row.organization_id === organizationId;
}

/**
 * `viewerRole` is required, not optional with a default: the observations
 * page of this book is audience-scoped (see the note_type lists above), and a
 * caller that forgot to say who is reading must fail to compile rather than
 * fall back to the widest audience.
 *
 * NOT THE GUARDIAN'S BOOK. GET /api/pilot/passbook hands a linked guardian
 * getGuardianPassbook (below) and never calls this for one. The 'parent'
 * handling that remains here (PASSBOOK_GUARDIAN_NOTE_TYPES, the absent notes
 * key) is a floor for any other caller, not permission to use this book as a
 * guardian's: it still carries dated rows, which OD-2026-09-30-004 d3 closed.
 */
export async function getAthletePassbook(
  organizationId: string,
  athleteId: string,
  viewerRole: PilotRole,
): Promise<AthletePassbook | null> {
  const allowedNoteTypes = passbookObservationNoteTypes(viewerRole);
  const allowedNoteTypeSet = new Set(allowedNoteTypes);

  /*
   * THE THIRD READER OF THESE TABLES, AND THE ONE THAT NEVER GOT THE SPLIT.
   *
   * The note_type filter above answers "which ROWS belong in this book". It
   * has never answered "which COLUMNS", and this book is read by the athlete
   * themself. It was read by every linked guardian too, until the Passbook
   * route began sending guardians only to getGuardianPassbook
   * (OD-2026-09-30-004 d3); the family filtering below stays as a defensive
   * floor for any direct or future caller that passes a family role.
   * Two staff-only fields were reaching family readers:
   *
   *   pilot.attendance.notes  Already staff-only on both of its other
   *                           readers -- the domain-get route and
   *                           getIntakeCaseAggregate, through
   *                           attendanceColumnsForReader. privacyTiers.ts
   *                           places the equivalent column on the other
   *                           attendance table at tier `organization` with
   *                           the note "Free text a coach typed about a
   *                           child". Same writing, same table, third reader,
   *                           no narrowing.
   *
   *   account identifiers     coach_account_id on every observation,
   *                           athlete.coach_id, and corner.coach.account_id.
   *                           An account_id is not an opaque handle on this
   *                           platform: staffProvisioning.ts:316 resolves it
   *                           as `existing?.account_id || accountIdHint ||
   *                           loginEmail`, and the admin invite route passes
   *                           the hint only when an admin typed one
   *                           (`body.account_id?.trim() || undefined`). So an
   *                           account_id IS a staff member's login email
   *                           unless somebody chose otherwise, and this book
   *                           was handing it to families three times over.
   *                           The guardian projection drops
   *                           pilot.parents.account_id and the
   *                           emergency-contact projection drops `email` on
   *                           exactly this ground.
   *
   * NOT A CLAIM THAT THE COACH IS A SECRET. A family knows who coaches their
   * child; what they should not be handed is a contact detail nobody decided
   * to give them. A family surface that wants to NAME the coach should render
   * the coach's full name, which is a join this function does not do -- a new
   * capability, not a narrowing of this one, in the same sense this module's
   * header already uses for the barrier read-back.
   */
  const staffReader = isOrganizationAdminRole(viewerRole) || viewerRole === 'coach';

  // WHO MAY BE HANDED pilot.sessions.notes AT ALL (A-FIN-08, owner decision
  // 2026-09-25: close the guardian exposure "in this slice").
  //
  // An ALLOWLIST, not `!== 'parent'`. The athlete's own note is theirs and
  // staff already read it through the dedicated coach route; every other
  // reader -- starting with the linked guardian this closed -- gets no note
  // key. Written this way round so a role added later is silently excluded
  // rather than silently included, which is the direction a mistake here
  // should fail.
  //
  // The Passbook route no longer brings a guardian here at all: it sends them
  // only to getGuardianPassbook (OD-2026-09-30-004 d3). This exclusion stays
  // as a defensive floor for any direct or future caller. The column is free
  // text written for a coach -- in practice by the child, though the row
  // cannot prove it -- and nobody has decided a parent is its audience.
  const sessionNotesReader = staffReader || viewerRole === 'athlete';

  // Scope B (OD-2026-09-29-002 item 10): a deleted athlete's book is marked
  // deleted with them. The mark is the athlete row's own deleted_at, so the
  // lookup that opens the book is the one place it has to be read: no row
  // here, no child query below, and the route answers exactly as it does for
  // an athlete id that does not exist.
  const athlete = await queryOne<AthleteRow>(
    `select organization_id, athlete_id, full_name, dob, weight_class, gym_status, active_flag, coach_id, created_at
     from pilot.athletes
     where organization_id = $1 and athlete_id = $2 and deleted_at is null`,
    [organizationId, athleteId],
  );

  if (!athlete || !belongsToOrganization(athlete, organizationId)) {
    return null;
  }

  const [sessionRows, attendanceRows, readinessRows, goalRows, observationRows, guardianRows, progressionGapRows] = await Promise.all([
    query<SessionRow>(
      `select organization_id, session_id, date, rpe::float8 as rpe${sessionNotesReader ? ', notes' : ''}, completed_flag
       from pilot.sessions
       where organization_id = $1 and athlete_id = $2
       order by date desc, created_at desc`,
      [organizationId, athleteId],
    ),
    // CT-13 / docs/current/ATTENDANCE_PRECEDENCE.md (ATTEND-1): one row per
    // athlete-day, the highest source winning outright, so a class check-in
    // shows once. This read used the legacy table, which a class check-in
    // never reaches. The view is read alone in this statement.
    query<ReconciledAttendanceRow>(
      `select organization_id, attendance_date::text as attendance_date, status, source
       from pilot.attendance_reconciled
       where organization_id = $1 and athlete_id = $2
       order by attendance_date desc`,
      [organizationId, athleteId],
    ),
    query<ReadinessRow>(
      `select organization_id, readiness_id::text, score::float8 as score, category, measured_at
       from pilot.readiness
       where organization_id = $1 and athlete_id = $2
       order by measured_at desc`,
      [organizationId, athleteId],
    ),
    query<GoalRow>(
      `select organization_id, goal_id, title, target_date, metric, status
       from pilot.goals
       where organization_id = $1 and athlete_id = $2
       order by target_date asc, created_at desc`,
      [organizationId, athleteId],
    ),
    query<CoachObservationRow>(
      // note_type is scoped to this reader's audience, exactly as
      // intake.ts's listParentMessages/listBarrierReports scope theirs. An
      // empty allow-list produces `= any('{}')`, which matches no row -- an
      // unrecognized role reads no observation rather than every one.
      `select organization_id, note_id::text${staffReader ? ', coach_account_id' : ''}, note_type, note_text, created_at
       from pilot.coach_observations
       where organization_id = $1 and athlete_id = $2
         and note_type = any($3::text[])
       order by created_at desc`,
      [organizationId, athleteId, [...allowedNoteTypes]],
    ),
    query<GuardianRow>(
      // parent_id is selected for staff only, as coach_account_id is above:
      // a guardian's record id never leaves the database for a family reader.
      `select g.organization_id${staffReader ? ', p.parent_id' : ''}, p.full_name, g.relationship_to_athlete
       from pilot.guardian_links g
       join pilot.parents p
         on p.organization_id = g.organization_id
        and p.parent_id = g.parent_id
       where g.organization_id = $1 and g.athlete_id = $2
       order by p.full_name asc, p.parent_id asc`,
      [organizationId, athleteId],
    ),
    query<ProgressionGapRow>(
      `select organization_id, gap_id, gap_type, gap_description, severity, detected_from, detection_data, status, created_at
       from pilot.progression_gaps
       where organization_id = $1 and athlete_id = $2
       order by created_at desc`,
      [organizationId, athleteId],
    ),
  ]);

  const sessions = sessionRows
    .filter((row) => belongsToOrganization(row, organizationId))
    .map((row) => mapSession(row, sessionNotesReader));
  const reconciledRows = attendanceRows.filter((row) => belongsToOrganization(row, organizationId));
  // A day the legacy row itself won keeps what only that table holds: LATE (the
  // view folds it into present) and the staff note. A day another source won
  // shows that source's status alone; lower sources are never added to it.
  // This is a separate statement, never joined to the view.
  const legacyDates = reconciledRows.filter((row) => row.source === 'attendance').map((row) => row.attendance_date);
  const legacyByDate = new Map<string, LegacyAttendanceRow[]>();
  if (legacyDates.length > 0) {
    const legacyRows = await query<LegacyAttendanceRow>(
      `select organization_id, attendance_date::text as attendance_date, status${staffReader ? ', notes' : ''}
       from pilot.attendance
       where organization_id = $1 and athlete_id = $2 and attendance_date = any($3::date[])
       order by attendance_date desc, created_at desc`,
      [organizationId, athleteId, legacyDates],
    );
    for (const row of legacyRows.filter((r) => belongsToOrganization(r, organizationId))) {
      legacyByDate.set(row.attendance_date, [...(legacyByDate.get(row.attendance_date) ?? []), row]);
    }
  }
  const attendance = reconciledRows.map((row) => {
    const legacy = row.source === 'attendance' ? legacyByDate.get(row.attendance_date) ?? [] : [];
    const normalized = legacy.map((l) => normalizeAttendanceStatus(l.status));
    const late = row.status === 'present' && normalized.includes('late') && !normalized.includes('present');
    // The view turns text outside its vocabulary into 'absent'. Where the only
    // legacy evidence for the day is such text, keep it as it was read, so it
    // still reads as an unsupported value and is never shown as a recorded absence.
    const unknownIdx = normalized.findIndex((n) => n === null);
    const unsupportedText = row.status === 'absent' && unknownIdx >= 0 && !normalized.includes('absent')
      ? legacy[unknownIdx].status.trim()
      : null;
    const notes = Array.from(new Set(
      legacy.map((l) => (typeof l.notes === 'string' ? l.notes.trim() : '')).filter((n) => n !== ''),
    )).join('\n');
    return mapAttendance({
      organization_id: row.organization_id,
      // The view has no row id; the day is unique in one athlete's book.
      attendance_id: `${row.source}:${row.attendance_date}`,
      attendance_date: row.attendance_date,
      status: unsupportedText ?? (late ? 'late' : row.status),
      notes,
    }, staffReader);
  });
  const readiness = readinessRows
    .filter((row) => belongsToOrganization(row, organizationId))
    .map((row) => ({
      readiness_id: row.readiness_id,
      score: row.score,
      category: row.category,
      measured_at: row.measured_at,
    }));
  const goals = goalRows
    .filter((row) => belongsToOrganization(row, organizationId))
    .map((row) => ({
      goal_id: row.goal_id,
      title: row.title,
      target_date: row.target_date,
      metric: row.metric,
      status: row.status,
    }));
  const observations = observationRows
    .filter((row) => belongsToOrganization(row, organizationId))
    // Second gate on the same rule the SQL above already applies, for the
    // same reason belongsToOrganization re-checks organization_id that the
    // WHERE clause already scoped: whatever a row's provenance, nothing
    // leaves this function whose note_type this reader was not cleared for.
    // The SQL filter is what keeps the rows off the wire; this is what makes
    // the guarantee independent of the query text staying correct.
    .filter((row) => allowedNoteTypeSet.has(row.note_type))
    .map((row) => ({
      note_id: row.note_id,
      ...(staffReader ? { coach_account_id: row.coach_account_id } : {}),
      note_type: row.note_type,
      note_text: row.note_text,
      created_at: row.created_at,
    }));
  const guardians = guardianRows
    .filter((row) => belongsToOrganization(row, organizationId))
    .map((row): PassbookGuardian => {
      // Named fields per reader, never the row minus a key (#1558).
      if (staffReader) {
        return {
          parent_id: row.parent_id,
          full_name: row.full_name,
          relationship_to_athlete: row.relationship_to_athlete,
        };
      }
      if (viewerRole === 'athlete') {
        return { full_name: row.full_name, relationship_to_athlete: row.relationship_to_athlete };
      }
      return { relationship_to_athlete: row.relationship_to_athlete };
    });
  const ownGapRows = progressionGapRows.filter((row) => belongsToOrganization(row, organizationId));
  // The athlete (or a parent, should one ever be brought here) reads the
  // family wording (Jason 2026-10-05; for an under-18, plain numbers,
  // OD-2026-11-17-004); everyone else reads the stored text, as the gaps
  // route does.
  const familyReaders = viewerRole === 'athlete' || viewerRole === 'parent'
    ? await getFamilyGapReaders(organizationId, athleteId, athlete.dob, ownGapRows)
    : null;
  const progressionGaps = ownGapRows
    .map((row, index) => ({
      gap_id: row.gap_id,
      gap_type: row.gap_type,
      gap_description: familyReaders
        ? familyGapDescription({
          gap_description: row.gap_description,
          detected_from: row.detected_from,
          detection_data: row.detection_data ?? null,
        }, familyReaders[index])
        : row.gap_description,
      severity: row.severity,
      // A rule name is never family wording: named for staff, absent for the athlete and parent.
      ...(staffReader ? { detected_from: row.detected_from } : {}),
      status: row.status,
      created_at: row.created_at,
    }));
  const unsupportedAttendance = Array.from(new Set(
    attendance
      .filter((entry) => entry.domain_status === 'unsupported')
      .map((entry) => entry.status),
  )).sort();
  const normalizedGymStatus = athlete.gym_status.trim().toLowerCase();
  const canonicalGymStatus = PASSBOOK_GYM_STATUSES.includes(normalizedGymStatus as PassbookGymStatus)
    ? normalizedGymStatus as PassbookGymStatus
    : null;

  return {
    athlete: {
      athlete_id: athlete.athlete_id,
      full_name: athlete.full_name,
      dob: athlete.dob,
      weight_class: athlete.weight_class,
      gym_status: athlete.gym_status,
      active_flag: athlete.active_flag,
      ...(staffReader ? { coach_id: athlete.coach_id } : {}),
      created_at: athlete.created_at,
      canonical_gym_status: canonicalGymStatus,
      gym_status_domain: canonicalGymStatus ? 'canonical' : 'unsupported',
    },
    pages: {
      attendance,
      sessions,
      readiness,
      goals,
      corner: {
        coach: staffReader ? { account_id: athlete.coach_id } : {},
        guardians,
        observations,
      },
      progression_gaps: progressionGaps,
    },
    status_domains: {
      attendance: {
        canonical_values: PASSBOOK_ATTENDANCE_STATUSES,
        unsupported_values: unsupportedAttendance,
      },
      gym_status: {
        canonical_values: PASSBOOK_GYM_STATUSES,
        unsupported_value: canonicalGymStatus ? null : athlete.gym_status,
        note: 'gym_status is a roster membership state, not a stamp code',
      },
    },
  };
}

/**
 * THE GUARDIAN'S BOOK (OD-2026-09-30-004 d3; the owner chose A: narrow this
 * read for a linked guardian to match ParentDigest, with no dated session
 * rows).
 *
 * ParentDigest is the parent's disclosure model: the child's name, coach
 * recognitions, milestones, and the completed-session COUNT -- never the
 * session log ("every date, RPE and note"). The first and last are all this
 * book holds that the digest also shows, so they are all a guardian gets.
 * Recognitions and milestones are not folded in: they have their own routes,
 * and adding them here would widen this read, not narrow it.
 *
 * A separate function rather than a branch in getAthletePassbook, so that no
 * query for a dated row runs on a guardian's behalf at all, and the return
 * type itself cannot carry a page. The count is countCompletedSessions, the
 * one the digest already shows, so the two cannot drift apart.
 */
export interface GuardianPassbook {
  athlete: Pick<AthleteRow, 'athlete_id' | 'full_name'>;
  completed_sessions: number;
}

export async function getGuardianPassbook(
  organizationId: string,
  athleteId: string,
): Promise<GuardianPassbook | null> {
  const athlete = await queryOne<Pick<AthleteRow, 'organization_id' | 'athlete_id' | 'full_name'>>(
    // Scope B, as in getAthletePassbook: a deleted athlete has no book, and
    // the count below is never taken for one.
    `select organization_id, athlete_id, full_name
     from pilot.athletes
     where organization_id = $1 and athlete_id = $2 and deleted_at is null`,
    [organizationId, athleteId],
  );

  if (!athlete || !belongsToOrganization(athlete, organizationId)) {
    return null;
  }

  return {
    athlete: { athlete_id: athlete.athlete_id, full_name: athlete.full_name },
    completed_sessions: await countCompletedSessions(organizationId, athleteId),
  };
}

/**
 * athleteIds: null = the whole organization (an organization admin); a list =
 * exactly those athletes. A coach's list comes from athleteIdsForCoach --
 * coach of record UNION active coverage (OD-2026-10-05-024 item 2) -- so a
 * covering coach sees the gaps of the athletes they are covering.
 */
export async function getCoachPassbookGapQueue(
  organizationId: string,
  athleteIds: readonly string[] | null,
): Promise<CoachPassbookGapQueueItem[]> {
  const rows = await query<CoachPassbookGapQueueRow>(
    `select
       g.organization_id,
       g.gap_id,
       g.gap_type,
       g.gap_description,
       g.severity,
       g.detected_from,
       g.status,
       g.created_at,
       a.athlete_id,
       a.full_name as athlete_name,
       a.coach_id,
       last_visit.attendance_date::text as last_attended_on,
       coalesce(absences.recorded_absences, 0)::int as recorded_absences_since_last_visit
     from pilot.progression_gaps g
     join pilot.athletes a
       on a.organization_id = g.organization_id
      and a.athlete_id = g.athlete_id
     left join lateral (
       -- CT-13 / docs/current/ATTENDANCE_PRECEDENCE.md: attendance is read
       -- through the reconciled view, one row per athlete-day with the highest
       -- source winning. This read used the legacy table, which a coach's
       -- class mark on /schedule never reaches, so the queue said "No recorded
       -- visit" for an athlete the schedule and performance analytics both
       -- showed present (LC-07). The view already folds a legacy 'late' into
       -- 'present'.
       select attendance_date
       from pilot.attendance_reconciled
       where organization_id = g.organization_id
         and athlete_id = g.athlete_id
         and status = 'present'
       order by attendance_date desc
       limit 1
     ) last_visit on true
     left join lateral (
       -- One row per athlete-day by construction, so count(*) is days.
       select count(*)::int as recorded_absences
       from pilot.attendance_reconciled
       where organization_id = g.organization_id
         and athlete_id = g.athlete_id
         and status = 'absent'
         and (last_visit.attendance_date is null or attendance_date > last_visit.attendance_date)
     ) absences on true
     where g.organization_id = $1
       and g.status not in ('completed', 'deferred')
       and ($2::text[] is null or a.athlete_id = any($2::text[]))
       -- Scope B: a deleted athlete's gaps are marked deleted with them.
       and a.deleted_at is null
     order by recorded_absences_since_last_visit desc, last_attended_on asc nulls first,
       case g.severity when 'critical' then 1 when 'high' then 2 when 'medium' then 3 else 4 end,
       g.created_at desc`,
    [organizationId, athleteIds],
  );

  const scope = athleteIds === null ? null : new Set(athleteIds);
  return rows
    .filter((row) => belongsToOrganization(row, organizationId))
    .filter((row) => scope === null || scope.has(row.athlete_id))
    .map((row) => ({
      gap_id: row.gap_id,
      gap_type: row.gap_type,
      gap_description: row.gap_description,
      severity: row.severity,
      detected_from: row.detected_from,
      status: row.status,
      created_at: row.created_at,
      athlete_id: row.athlete_id,
      athlete_name: row.athlete_name,
      coach_id: row.coach_id,
      last_attended_on: row.last_attended_on,
      recorded_absences_since_last_visit: row.recorded_absences_since_last_visit,
    }));
}
