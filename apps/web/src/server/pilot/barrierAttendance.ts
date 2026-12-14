/**
 * WHICH BARRIERS GO WITH LOWER ATTENDANCE, GYM-WIDE (lane BARRIER-1a,
 * CAP-AD-006; plan docs/current/BARRIER1_PLAN.md, OVERWATCH: GO on #2518).
 *
 * For one complete past calendar quarter of the caller's gym: for each barrier
 * kind a guardian can report (BARRIER_NOTE_TYPES, intake.ts), the attendance of
 * the athletes whose family reported it that quarter beside the athletes whose
 * family did not. Grouped figures only.
 *
 * WHO IS COUNTED. Live athletes of the gym (deleted_at is null; not only those
 * active today, so deactivating an athlete later does not change a past
 * quarter, as the board report, boardSummary.ts) with at least one present or
 * absent day in the quarter in pilot.attendance_reconciled (CT-13: the one
 * attendance record a figure reads, OD-2026-09-28-008). "Reported" means a
 * barrier row of that kind whose gym-local filing day falls in the quarter,
 * read by note_type as every other barrier reader reads it, less any row whose
 * recorded author_role says staff wrote it (intake/domain-upsert takes
 * note_type from its payload, so a staff note could carry a barrier type; it
 * is not a family's report). A row with no recorded role (written before the
 * column existed) counts, as it does in the coach's barrier inbox. A report's
 * text, author and id are never selected.
 *
 * WHAT A GROUP SHOWS. Athletes; present days per athlete; present / (present +
 * absent), the register rule the coach's rate uses (attendancePrecedence.ts):
 * excused days count against nothing and an unmarked day is not an absence.
 * The share is to the whole percent and days per athlete to one decimal, no
 * finer, so the figures carry no more than the page shows.
 *
 * THE MINIMUM GROUP (CAP-AD-009). A kind shows figures only when BOTH of its
 * groups pass boardAggregateStatus (5 or more athletes, boardSummary.ts). If
 * either does not, both are held back: the gym's total for the quarter can be
 * read elsewhere, so one shown side would give the other by subtraction. No
 * "any barrier" row, which with the two kinds would let an athlete reporting
 * both be isolated. Quarters are complete, past, one length and never overlap
 * (parseCompletePastQuarter), so two different quarters never share a day and
 * the current quarter, which moves daily, cannot be read.
 *
 * WHAT THIS DOES NOT STOP (reviewer finding on #2518). A past quarter's records
 * can still change: staff can add an attendance day with a past date, and
 * deleting an athlete drops them. A reader who makes such a change and reads
 * the same quarter before and after can see which group one athlete is in. The
 * readers here are exactly the staff who already read every barrier report by
 * name (/api/pilot/coach/barrier-reports) and every athlete's attendance, so
 * this discloses nothing they cannot already read; it is said here so no one
 * relies on this view as a barrier against them.
 *
 * WHAT IT IS NOT. It says what went together, never what caused it. It writes
 * nothing, flags no athlete, changes no plan and sends nothing (CAP-AD-010).
 * No athlete id or name leaves this module. No AI.
 *
 * WHO MAY READ: coach, organization_admin and admin (the route's requireRole,
 * DECISION_LOOP_ROLES, as /api/pilot/coach/barrier-reports) with an ACTIVE
 * staff membership in this gym (staffNoteRoleInOrganization, as the
 * stopped-coming list), checked here before anything is read.
 */

import { GYM_TIME_ZONE } from '../../lib/gymTime';

import type { ActorIdentity } from './access';
import { type BoardAggregateStatus, BOARD_MINIMUM_COHORT_SIZE, boardAggregateStatus, safeCount } from './boardSummary';
import { query } from './db';
import { ForbiddenError } from './errors';
import { BARRIER_NOTE_TYPES } from './intake';
import { staffNoteRoleInOrganization } from './sessionStaffNotes';

export type BarrierKind = (typeof BARRIER_NOTE_TYPES)[number];

export interface QuarterWindow {
  /** YYYY-Qn */
  readonly quarter: string;
  /** First gym day of the quarter, YYYY-MM-DD. */
  readonly from: string;
  /** Last gym day of the quarter, YYYY-MM-DD. */
  readonly to: string;
}

const QUARTER_PATTERN = /^(\d{4})-Q([1-4])$/;

/**
 * The quarter named, when it is a complete calendar quarter that ended before
 * `today` (the gym-local day); otherwise null. The current quarter and any
 * later one are refused: figures that move day to day would let a reader watch
 * one new report move an athlete between groups.
 */
export function parseCompletePastQuarter(value: string | null, today: string): QuarterWindow | null {
  const match = value === null ? null : QUARTER_PATTERN.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const index = Number(match[2]) - 1;
  if (year < 2000) return null;
  const firstMonth = index * 3;
  const from = new Date(Date.UTC(year, firstMonth, 1)).toISOString().slice(0, 10);
  const to = new Date(Date.UTC(year, firstMonth + 3, 0)).toISOString().slice(0, 10);
  if (!(to < today)) return null;
  return { quarter: `${year}-Q${index + 1}`, from, to };
}

export interface BarrierGroupFigures {
  readonly athletes: number;
  /** Present days in the quarter / athletes, one decimal. */
  readonly days_present_per_athlete: number;
  /**
   * The group's present days over its present and absent days, pooled over the
   * group (not an average of each athlete's rate), to the whole percent (two
   * decimals). An athlete with more marked days weighs more.
   */
  readonly present_share: number;
}

export interface BarrierKindFigures {
  readonly kind: BarrierKind;
  /** 'available' only when both groups have the minimum group or more. */
  readonly status: BoardAggregateStatus;
  readonly reported: BarrierGroupFigures | null;
  readonly not_reported: BarrierGroupFigures | null;
}

export interface BarrierAttendance extends QuarterWindow {
  readonly scope: 'organization_aggregate';
  readonly minimum_group_size: number;
  readonly time_zone: string;
  readonly kinds: readonly BarrierKindFigures[];
}

export interface BarrierGroupRow {
  kind: string;
  reported: boolean;
  athletes: number;
  days_present: number;
  days_absent: number;
}

interface GroupCounts {
  athletes: number;
  present: number;
  absent: number;
}

function countsFor(rows: readonly BarrierGroupRow[], kind: BarrierKind, reported: boolean): GroupCounts {
  const row = rows.find((candidate) => candidate.kind === kind && candidate.reported === reported);
  return {
    athletes: safeCount(row?.athletes ?? 0),
    present: safeCount(row?.days_present ?? 0),
    absent: safeCount(row?.days_absent ?? 0),
  };
}

function figures(counts: GroupCounts): BarrierGroupFigures {
  return {
    athletes: counts.athletes,
    days_present_per_athlete: Math.round((counts.present / counts.athletes) * 10) / 10,
    present_share: Math.round((counts.present / (counts.present + counts.absent)) * 100) / 100,
  };
}

/** The per-kind figures from the grouped rows, with the minimum group applied to both groups together. */
export function buildBarrierKinds(rows: readonly BarrierGroupRow[]): BarrierKindFigures[] {
  return BARRIER_NOTE_TYPES.map((kind) => {
    const reported = countsFor(rows, kind, true);
    const notReported = countsFor(rows, kind, false);
    let status: BoardAggregateStatus;
    if (reported.athletes + notReported.athletes === 0) {
      status = 'unavailable';
    } else if (
      boardAggregateStatus(reported.present + reported.absent, reported.athletes) !== 'available'
      || boardAggregateStatus(notReported.present + notReported.absent, notReported.athletes) !== 'available'
    ) {
      status = 'insufficient_data';
    } else {
      status = 'available';
    }
    return {
      kind,
      status,
      reported: status === 'available' ? figures(reported) : null,
      not_reported: status === 'available' ? figures(notReported) : null,
    };
  });
}

const GROUPS_SQL = `with counted as (
     select r.athlete_id,
            count(*) filter (where r.status = 'present')::int as days_present,
            count(*) filter (where r.status = 'absent')::int as days_absent
       from pilot.attendance_reconciled r
       join pilot.athletes a
         on a.organization_id = r.organization_id and a.athlete_id = r.athlete_id
      where r.organization_id = $1
        and a.deleted_at is null
        and r.attendance_date between $2::date and $3::date
        and r.status in ('present', 'absent')
      group by r.athlete_id
   ),
   reported as (
     select distinct co.athlete_id, co.note_type
       from pilot.coach_observations co
      where co.organization_id = $1
        and co.note_type = any($4::text[])
        and (co.author_role is null or co.author_role = 'parent')
        and (co.created_at at time zone $5::text)::date between $2::date and $3::date
   )
   select k.kind,
          (rep.athlete_id is not null) as reported,
          count(*)::int as athletes,
          coalesce(sum(c.days_present), 0)::int as days_present,
          coalesce(sum(c.days_absent), 0)::int as days_absent
     from counted c
     cross join unnest($4::text[]) as k(kind)
     left join reported rep on rep.athlete_id = c.athlete_id and rep.note_type = k.kind
    group by k.kind, (rep.athlete_id is not null)`;

export async function getBarrierAttendance(actor: ActorIdentity, window: QuarterWindow): Promise<BarrierAttendance> {
  if (!(await staffNoteRoleInOrganization(actor))) {
    throw new ForbiddenError('Forbidden: only a coach or the gym admin of this gym reads barriers and attendance');
  }
  const rows = await query<BarrierGroupRow>(GROUPS_SQL, [
    actor.organizationId,
    window.from,
    window.to,
    [...BARRIER_NOTE_TYPES],
    GYM_TIME_ZONE,
  ]);
  return {
    scope: 'organization_aggregate',
    quarter: window.quarter,
    from: window.from,
    to: window.to,
    minimum_group_size: BOARD_MINIMUM_COHORT_SIZE,
    time_zone: GYM_TIME_ZONE,
    kinds: buildBarrierKinds(rows),
  };
}
