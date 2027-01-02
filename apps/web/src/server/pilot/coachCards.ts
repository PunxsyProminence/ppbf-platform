import { randomUUID } from 'node:crypto';

import type { PoolClient } from 'pg';

import {
  accessibleAthleteIds,
  isOrganizationAdminRole,
  type ActorIdentity,
} from './access';
import { query, queryOne } from './db';
import type { DrillScaleLevel } from './drillLibraryV3';
import { ValidationError } from './errors';
import {
  assertDrillClearOfMedicalRestriction,
  drillIsAtSparringLevel,
  membersBlockedToday,
} from './medicalRestrictions';
import {
  ASSIGNMENT_DRILL_JOIN,
  ASSIGNMENT_FIELDS,
  assertNewAssignmentMeetsCueRule,
  assignableDrillPredicate,
  drillHasLevel,
  drillNotAssignable,
  requireAssignableDrillId,
  type DrillAssignment,
  whyNotAtLevel,
} from './progression';

// The shared projection plus the one column this feature's migration adds.
// Only card reads name it, so an assignment surface that predates Coach
// Cards keeps working on a database that has not taken the migration yet.
const CARD_FIELDS = `${ASSIGNMENT_FIELDS}, a.issuance_id`;

// Coach Cards: the thinnest operational layer over the existing assignment
// spine. A card IS a pilot.drill_assignments row -- issued by a coach with
// no detection gap behind it (gap_id NULL, relaxed by
// pilot_slice_postgres_coach_cards_migration.sql), either to one athlete or
// to every active member of a pilot.programs program. The athlete logs
// completions against it and the coach verifies them through the
// completions machinery that already exists; nothing here invents a second
// engine.
//
// This module deliberately reuses progression.ts's ASSIGNMENT_FIELDS
// projection and drill join so a card and a gap-driven assignment are the
// same shape on every surface that reads them.

/** A completion as the coach's card list carries it, aggregated per card. */
export interface CoachCardCompletion {
  completion_id: string;
  completed_at: string;
  reps_completed: number | null;
  notes: string;
  verification_status: 'pending' | 'verified' | 'disputed';
  verified_at: string | null;
}

/** One card row plus the athlete's name and its completion history. */
export interface CoachCardRow extends DrillAssignment {
  // Shared tag across the rows one group Coach Card issuance created; null
  // on an individual card. It lives on the CARD row rather than on
  // DrillAssignment because the column arrives with this feature's own
  // migration -- see the note on ASSIGNMENT_FIELDS in progression.ts.
  issuance_id: string | null;
  athlete_name: string;
  completions: CoachCardCompletion[];
}

export interface IssuedCardReport {
  athlete_id: string;
  athlete_name: string;
  assignment_id: string;
}

export interface SkippedMemberReport {
  athlete_id: string;
  athlete_name: string;
}

export interface ProgramIssuanceResult {
  program_id: string;
  program_name: string;
  issuance_id: string;
  issued: IssuedCardReport[];
  // Active members of the program the ISSUING COACH cannot access under
  // accessibleAthleteIds (assigned athletes plus active coverage). Their ids
  // and names are returned so the coach's report can say honestly who did
  // NOT get the card. This is not a disclosure: coach-visible athlete names
  // are org-wide by existing doctrine (see /api/pilot/athletes/list, where a
  // coach reads every athlete's name and gym status to plan a floor).
  skipped: SkippedMemberReport[];
  // Members this coach may reach who were NOT issued a sparring-level card
  // because a USA Boxing medical restriction is on file for them today (lane
  // P22b; Overwatch Q3: issue to everyone else, list these as skipped). Ids
  // and names only -- never anything about the restriction itself.
  // Present only when non-empty, so an unrestricted program's report is unchanged.
  skipped_medical_restriction?: SkippedMemberReport[];
}

/**
 * What a Coach Card carries. W-D3, OD-2026-09-18-001: drillId is REQUIRED and
 * names an active operational drill in the issuing gym; the card's wording is
 * snapshotted from that drill by the writer, so there is no drillName or
 * drillDescription for a caller to supply. drillDifficulty alone may still be
 * set explicitly, overriding the drill's own difficulty exactly as before.
 */
interface CardContent {
  drillId: string;
  drillDifficulty?: string;
  repCount?: number;
  durationMinutes?: number;
  frequencyPerWeek?: number;
  dueDate?: string;
}

function newAssignmentId(): string {
  // Same shape assignDrill writes, so a card is indistinguishable from any
  // other assignment wherever an assignment_id travels.
  return `assignment_${Date.now()}_${randomUUID().substring(0, 8)}`;
}

/**
 * Issue an individual Coach Card: one gap-free assignment for one athlete.
 *
 * Same write as assignDrill minus the gap -- no progression_gaps row is
 * touched because none exists to touch. Authorization
 * (assertActorCanAccessAthlete) is enforced at the route exactly as it is
 * for gap-driven assignments. A single INSERT is atomic on its own, so no
 * explicit transaction is opened.
 *
 * `client` puts the insert AND the cue-rule read above it on the caller's
 * transaction, so a card issued as one step of a larger write (issuing a
 * workout template) commits or rolls back with it, the rule sees a drill
 * adopted earlier on that same transaction, and nothing here takes a second
 * connection from the pool while the caller holds one. Omitted, both are the
 * pooled read and the pooled insert they have always been.
 *
 * Two levels, never both. demandLevel gives this one drill out at a level of
 * its library row: it is stored, and a level the drill does not have is
 * refused. Only improvementIssue.ts passes one (ALGO-IMPROVE slice 14b). stepLevel is a
 * workout step's own, kept on the step: here it counts for the medical check
 * and is not stored.
 */
export async function issueCoachCard(params: {
  organizationId: string;
  athleteId: string;
  assignedByAccountId: string;
  demandLevel?: DrillScaleLevel | null;
  stepLevel?: DrillScaleLevel | null;
} & CardContent, client?: PoolClient): Promise<DrillAssignment> {
  const drillId = requireAssignableDrillId(params.drillId);
  const demandLevel = params.demandLevel ?? null;
  if (demandLevel !== null && params.stepLevel) throw new Error('issueCoachCard: one level, not two');
  // Spread rather than passed as `client`: with no transaction the rule is
  // called with the two arguments it always has, not a trailing undefined.
  const onClient: [] | [PoolClient] = client ? [client] : [];
  await assertNewAssignmentMeetsCueRule(params.organizationId, drillId, ...onClient);
  // P22b: a sparring-level card is not issued to a restricted member.
  await assertDrillClearOfMedicalRestriction({
    organizationId: params.organizationId,
    athleteId: params.athleteId,
    drillId,
    demandLevel: demandLevel ?? params.stepLevel ?? null,
    client,
  });
  const run = client
    ? async (text: string, values: unknown[]) => (await client.query<DrillAssignment>(text, values)).rows
    : (text: string, values: unknown[]) => query<DrillAssignment>(text, values);

  // Resolve and snapshot in one statement, as assignDrill does: an unknown,
  // cross-org, reference-library or retired drill_id selects nothing and so
  // inserts nothing. Still a single statement, so still atomic without an
  // explicit transaction. The casts are needed for the same reason as there --
  // parameters in an INSERT ... SELECT list do not take the target column type.
  const rows = await run(
    `with a as (
      insert into pilot.drill_assignments (
        assignment_id, organization_id, gap_id, athlete_id, assigned_by_account_id,
        drill_name, drill_description, drill_difficulty, rep_count, duration_minutes,
        frequency_per_week, due_date, drill_id, issuance_id, status, completion_percentage${demandLevel === null ? '' : ', demand_level'}
      )
      select $1::text, d.organization_id, null, $4::text, $5::text,
             d.name, d.focus, coalesce($6::text, d.difficulty),
             $7::integer, $8::integer, $9::integer, $10::date,
             d.drill_id, null, 'assigned', 0${demandLevel === null ? '' : ', $11::text'}
      from pilot.drills d
      where ${assignableDrillPredicate('$2', '$3')}${demandLevel === null ? '' : ` and ${drillHasLevel('$11')}`}
      returning assignment_id, organization_id, gap_id, athlete_id, drill_id, drill_name,
               drill_description, drill_difficulty, rep_count, duration_minutes,
               frequency_per_week, due_date, status, completion_percentage,
               assigned_by_account_id, assigned_at, issuance_id, created_at${demandLevel === null ? '' : ', demand_level'}
    )
    select ${CARD_FIELDS}
    from a
    ${ASSIGNMENT_DRILL_JOIN}`,
    [
      newAssignmentId(),
      params.organizationId,
      drillId,
      params.athleteId,
      params.assignedByAccountId,
      params.drillDifficulty || null,
      params.repCount || null,
      params.durationMinutes || null,
      params.frequencyPerWeek || null,
      params.dueDate || null,
      ...(demandLevel === null ? [] : [demandLevel]),
    ],
  );
  if (rows.length === 0) {
    throw demandLevel === null ? drillNotAssignable() : await whyNotAtLevel(params.organizationId, drillId, client);
  }
  return rows[0];
}

/**
 * Issue a group Coach Card: one gap-free assignment per authorized ACTIVE
 * member of a program, all sharing one generated issuance_id.
 *
 * Resolution is org-scoped end to end: the program is looked up by
 * (organization_id, program_id) and a miss returns null so the route can
 * answer with hiddenNotFound -- another gym's program_id must read as
 * absent, never as "exists but not yours". Members come from
 * pilot.program_memberships joined by (organization_id, program_name),
 * ACTIVE rows only -- lapsed and ended memberships are history, not the
 * group. The member set is then intersected with accessibleAthleteIds for
 * the acting coach; members outside that set are reported as skipped (see
 * SkippedMemberReport for why returning their names is not a leak).
 *
 * All issued rows land in ONE multi-row INSERT (the
 * rosterImport#createAthletesBatch pattern): a single statement is a single
 * transaction, so a group card can never half-issue.
 */
export async function issueCoachCardToProgram(params: {
  actor: ActorIdentity;
  programId: string;
} & CardContent): Promise<ProgramIssuanceResult | null> {
  const organizationId = params.actor.organizationId;
  const drillId = requireAssignableDrillId(params.drillId);

  // status comes back with the row rather than being filtered in the WHERE,
  // because the two refusals are deliberately DIFFERENT shapes. A program in
  // another gym must be indistinguishable from one that does not exist
  // (null -> hiddenNotFound at the route), or the endpoint becomes a probe
  // for other gyms' program ids. An ARCHIVED program in the caller's OWN gym
  // is not a secret -- a coach reads it in the catalog they are shown -- so
  // hiding it there would only leave them staring at a 404 for a program
  // they can see. They get told why.
  const program = await queryOne<{ program_id: string; program_name: string; status: string }>(
    `select program_id, program_name, status from pilot.programs
     where organization_id = $1 and program_id = $2`,
    [organizationId, params.programId],
  );
  if (!program) {
    return null;
  }

  // Archiving a program deliberately does NOT touch its membership rows --
  // enrollment history outlives the group it names (see programs.ts). That
  // is precisely why this check has to exist: without it, the active
  // memberships of a closed group are still found and real work is still
  // issued to it. The form already excludes archived programs from new
  // work; this is the same rule where it is actually enforceable, for a
  // program_id that arrived by any other route.
  if (program.status !== 'active') {
    throw new ValidationError(
      `That program is archived, so it cannot be issued new work. Reactivate "${program.program_name}" first.`,
      'PROGRAM_ARCHIVED',
    );
  }

  // The drill is checked here as well as inside the insert below, and only one
  // of the two is load-bearing for safety. The insert is the guarantee -- it
  // reads the drill in the same statement that writes the rows, so a retired or
  // foreign drill can never be written. This earlier read exists for the case
  // the insert never reaches: a program with no member this coach may reach
  // returns early without writing anything, and without this an unassignable
  // drill_id would come back from that path as a successful, empty issuance
  // instead of the refusal every other path gives it.
  const drill = await queryOne<{ drill_id: string }>(
    `select d.drill_id from pilot.drills d where ${assignableDrillPredicate('$1', '$2')}`,
    [organizationId, drillId],
  );
  if (!drill) {
    throw drillNotAssignable();
  }
  // A group card is a new assignment for every member: the cue rule applies once.
  await assertNewAssignmentMeetsCueRule(organizationId, drillId);

  const members = await query<{ athlete_id: string; athlete_name: string }>(
    `select m.athlete_id, a.full_name as athlete_name
     from pilot.program_memberships m
     join pilot.athletes a
       on a.organization_id = m.organization_id and a.athlete_id = m.athlete_id
      -- On the JOIN rather than the WHERE: an inner join makes them equivalent
      -- here, and putting it beside the join keeps it with the table it filters.
      and a.deleted_at is null
     where m.organization_id = $1 and m.program_name = $2 and m.status = 'active'
     order by a.full_name asc, m.athlete_id asc`,
    [organizationId, program.program_name],
  );

  const accessible = await accessibleAthleteIds(
    params.actor,
    members.map((member) => member.athlete_id),
  );
  const reachable = members.filter((member) => accessible.has(member.athlete_id));
  // P22b (Q3): for a sparring-level drill, a reachable member with a USA
  // Boxing medical restriction blocking today is skipped and listed; everyone
  // else is issued. Probed only for members this coach may reach, so the
  // report never says anything about anyone else.
  const restrictedIds = reachable.length > 0 && (await drillIsAtSparringLevel(organizationId, drillId))
    ? await membersBlockedToday(organizationId, reachable.map((member) => member.athlete_id))
    : new Set<string>();
  const authorized = reachable.filter((member) => !restrictedIds.has(member.athlete_id));
  const skippedMedicalRestriction = reachable
    .filter((member) => restrictedIds.has(member.athlete_id))
    .map(({ athlete_id, athlete_name }) => ({ athlete_id, athlete_name }));
  const skipped = members
    .filter((member) => !accessible.has(member.athlete_id))
    .map(({ athlete_id, athlete_name }) => ({ athlete_id, athlete_name }));

  const issuanceId = `issuance_${Date.now()}_${randomUUID().substring(0, 8)}`;

  if (authorized.length === 0) {
    // Nothing to write: the issuance_id identifies this attempt in the
    // report, and by construction no row carries it.
    return {
      program_id: program.program_id,
      program_name: program.program_name,
      issuance_id: issuanceId,
      issued: [],
      skipped,
      ...(skippedMedicalRestriction.length > 0 ? { skipped_medical_restriction: skippedMedicalRestriction } : {}),
    };
  }

  // Shared values once, then two per member. $1..$9 are the card itself; each
  // member tuple appends (assignment_id, athlete_id).
  const values: unknown[] = [
    organizationId,
    drillId,
    params.actor.accountId,
    params.drillDifficulty || null,
    params.repCount || null,
    params.durationMinutes || null,
    params.frequencyPerWeek || null,
    params.dueDate || null,
    issuanceId,
  ];
  const tuples = authorized.map((member, index) => {
    const base = 10 + index * 2;
    values.push(newAssignmentId(), member.athlete_id);
    return `($${base}::text, $${base + 1}::text)`;
  });

  // Still ONE statement, so a group card still can never half-issue -- now
  // resolving and snapshotting the drill for every member in that same
  // statement. Crossing the drill with the member tuples means a drill that is
  // no longer an active drill of this gym yields zero rows for EVERYONE rather
  // than a card for some members and not others.
  const inserted = await query<{ assignment_id: string; athlete_id: string }>(
    `insert into pilot.drill_assignments (
       assignment_id, organization_id, gap_id, athlete_id, assigned_by_account_id,
       drill_name, drill_description, drill_difficulty, rep_count, duration_minutes,
       frequency_per_week, due_date, drill_id, issuance_id, status, completion_percentage
     )
     select m.assignment_id, d.organization_id, null, m.athlete_id, $3::text,
            d.name, d.focus, coalesce($4::text, d.difficulty),
            $5::integer, $6::integer, $7::integer, $8::date,
            d.drill_id, $9::text, 'assigned', 0
     from pilot.drills d
     cross join (values ${tuples.join(', ')}) as m(assignment_id, athlete_id)
     where ${assignableDrillPredicate('$1', '$2')}
     returning assignment_id, athlete_id`,
    values,
  );
  // The drill passed the check above but was retired before this statement
  // ran -- the one race only the insert itself can close.
  if (inserted.length === 0) {
    throw drillNotAssignable();
  }
  const assignmentByAthlete = new Map(inserted.map((row) => [row.athlete_id, row.assignment_id]));

  return {
    program_id: program.program_id,
    program_name: program.program_name,
    issuance_id: issuanceId,
    issued: authorized.map((member) => ({
      athlete_id: member.athlete_id,
      athlete_name: member.athlete_name,
      assignment_id: assignmentByAthlete.get(member.athlete_id) as string,
    })),
    skipped,
    ...(skippedMedicalRestriction.length > 0 ? { skipped_medical_restriction: skippedMedicalRestriction } : {}),
  };
}

/**
 * Every Coach Card the actor may currently read -- gap_id IS NULL is what
 * makes a row a card. Each row carries the athlete's name and the card's
 * full completion history, so the coach's list shows per-athlete progress
 * and offers verify/dispute without a second round trip.
 *
 * TWO SCOPES, AND ONLY ONE OF THEM IS THE BOUNDARY.
 *
 * The boundary is the access gate's, evaluated NOW, on every read. Since
 * issue #1480 (OD-2026-10-11-007) a coach reaches every live athlete of their
 * own gym, exactly as an organization admin does, so the boundary for both is
 * the join below: the athlete's row in the actor's own organization with
 * deleted_at null. (It was athleteIdsForCoach -- coach of record UNION live
 * coverage -- until the gate widened; left that way it hid from a coach the
 * cards they had issued to any other athlete of the gym.) The issuer filter
 * that sits beside it is a convenience ("cards I issued"), not a permission.
 *
 * That distinction is the whole point. This function first shipped scoped
 * by assigned_by_account_id ALONE, and issuer identity never changes: once
 * a coach had issued a card, they kept reading that athlete's name, their
 * completion notes and their verification state forever -- past whatever
 * ended their reach (then a reassignment or a lapsed coverage grant; since
 * #1480, the athlete's deletion).
 * assertActorCanAccessAthlete would have refused them, and the verify
 * branch of /api/pilot/progression/completions DOES recheck before it
 * flips anything, so the write was already bounded while the read was not.
 * A read of a child's notes is not a lesser thing than a write.
 *
 * An organization admin administers the whole gym's records, so their read
 * is org-wide and carries no issuer filter -- unchanged, and the reason the
 * card does not disappear from the gym when a coach loses access to it.
 *
 * Any other role reads nothing: `= any('{}')` is false for every row. null
 * means "bounded by the join alone" and is for the two roles the gate admits
 * to the whole gym.
 */
export async function listCoachCards(actor: ActorIdentity): Promise<CoachCardRow[]> {
  const organizationId = actor.organizationId;
  const isAdmin = isOrganizationAdminRole(actor.role);
  const issuedByAccountId = isAdmin ? null : actor.accountId;
  const athleteIds = isAdmin || actor.role === 'coach' ? null : [];
  return query<CoachCardRow>(
    `select ${CARD_FIELDS},
            ath.full_name as athlete_name,
            coalesce(comp.completions, '[]'::json) as completions
     from pilot.drill_assignments a
     ${ASSIGNMENT_DRILL_JOIN}
     join pilot.athletes ath
       on ath.organization_id = a.organization_id and ath.athlete_id = a.athlete_id
      and ath.deleted_at is null
     left join lateral (
       select json_agg(json_build_object(
                'completion_id', c.completion_id,
                'completed_at', c.completed_at,
                'reps_completed', c.reps_completed,
                'notes', c.notes,
                'verification_status', c.verification_status,
                'verified_at', c.verified_at
              ) order by c.completed_at desc) as completions
       from pilot.assignment_completions c
       where c.organization_id = a.organization_id and c.assignment_id = a.assignment_id
     ) comp on true
     where a.organization_id = $1
       and a.gap_id is null
       -- The access boundary, re-evaluated on every read.
       and ($3::text[] is null or a.athlete_id = any($3::text[]))
       -- "Cards I issued": a convenience filter, never the boundary.
       and ($2::text is null or a.assigned_by_account_id = $2)
     order by a.assigned_at desc, ath.full_name asc, a.athlete_id asc`,
    [organizationId, issuedByAccountId, athleteIds],
  );
}
