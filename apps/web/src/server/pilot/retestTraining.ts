import { GYM_TIME_ZONE } from '@/src/lib/gymTime';

import { type ActorIdentity } from './access';
import { listAthleteAssessmentHistory, PPBF_ASSESSMENT_PROTOCOLS } from './assessmentResults';
import { listAthleteAttendanceDays } from './attendancePrecedence';
import { organizationActionableRoster } from './coachAthleteRoster';
import { query } from './db';
import { listMobilityReadings } from './mobilityTests';
import { listRestMarks } from './restMarks';

// EACH REPEATED PHYSICAL TEST, BESIDE THE TRAINING RECORDED BETWEEN (lane ADAPT-1,
// CAP-D-009; docs/current/ADAPT1_PLAN.md, OVERWATCH: GO on #2534).
//
// For ONE athlete: every two neighbouring results of the same physical test (same
// test, same side, same unit), and, for the gym days strictly between the two test
// days, what the existing records hold: register days, attempts logged, holds and
// rest or away marks. Side by side, as recorded.
//
// WHAT IT DOES NOT SAY. No reliability, smallest real change or retest interval is
// established for these tests (assessmentResults.ts header), so a difference is a
// number of units "more" or "less", never better, worse or improved. Nothing here
// says the training caused a difference, labels the athlete, scores or ranks. Two
// results taken different ways (timing or measuring method) are not compared, as
// ATHL-1b does for times. The 20-m shuttle carries level and shuttle, never
// converted, so no difference is computed for it. No AI.
//
// THE DAYS BETWEEN leave out both test days: a result has a date and no time, so
// training on a test day cannot be put before or after it.
//
// AUTHORIZATION IS THE CALLER'S (requireRole + assertActorCanAccessAthlete in the
// route). Every read here is bound to the caller's organization and this athlete.
// The rest-mark read keeps restMarks.ts's own active-membership check; a refusal or
// any failed training read marks only that part unavailable, never zero. Nothing is
// written: holds come from a read-only select (listTrainingHolds' expiry sweep writes).
// No note, reason, explanation, lift condition, account id, name or record id is
// selected or returned. Skill ratings are not physical tests and are left out.

export type RetestKind = 'jump' | 'shuttle' | 'timed' | 'mobility';
export type RetestSide = 'left' | 'right' | 'none';

export interface RetestResult {
  administered_on: string;
  value: number;
  /** 20-m shuttle only: the shuttle within the level in `value`. */
  shuttle: number | null;
  /** Timed and mobility only. */
  method: string | null;
}

/** One result as it reaches the pairing, ordered by recorded_at within a day. */
export interface RetestInput extends RetestResult {
  protocol_id: string;
  test_name: string;
  kind: RetestKind;
  side: RetestSide;
  unit: string;
  recorded_at: string;
  /** Breaks a tie on recorded_at, as the mobility read does; never returned. */
  order_id: string;
}

export type RetestDifference =
  | { kind: 'more' | 'less'; amount: number }
  | { kind: 'same' }
  | { kind: 'not_compared' }
  | { kind: 'not_computed' };

/** 'not_on_roster': rest marks for an athlete who is not a live athlete of the coach's gym (deleted
 *  after the route's access gate passed), whom the rest-marks list does not show either. */
export type Part<T> = { status: 'read'; value: T } | { status: 'unavailable' } | { status: 'not_on_roster' };

export interface DaysBetween {
  first_day: string;
  last_day: string;
  days: number;
  register: Part<{ present: number; absent: number; excused: number }>;
  attempts: Part<{ total: number; by_measure: { metric_kind: string; count: number }[] }>;
  /** last_day is null while a hold is still on, including one with a future expiry. */
  holds: Part<{ scope: string; first_day: string; last_day: string | null }[]>;
  rest_marks: Part<{ kind: string; first_day: string; last_day: string }[]>;
}

export interface RetestPair {
  earlier: RetestResult;
  later: RetestResult;
  difference: RetestDifference;
  /** Null when the two tests were on the same or neighbouring days. */
  between: DaysBetween | null;
}

export interface RetestGroup {
  protocol_id: string;
  test_name: string;
  kind: RetestKind;
  side: RetestSide;
  unit: string;
  results: number;
  /** Newest first. Empty when the test was done once. */
  pairs: RetestPair[];
}

export interface RetestTraining {
  groups: RetestGroup[];
  /** Older results exist and are not shown. */
  truncated: boolean;
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function dayCount(first: string, last: string): number {
  return Math.round((Date.parse(`${last}T00:00:00Z`) - Date.parse(`${first}T00:00:00Z`)) / 86_400_000) + 1;
}

function difference(earlier: RetestInput, later: RetestInput): RetestDifference {
  if (later.kind === 'shuttle') return { kind: 'not_computed' };
  // As ATHL-1b's timedTestChanges: a result with no method is shown, never compared (two missing methods included).
  if ((later.kind === 'timed' || later.kind === 'mobility')
    && (!earlier.method?.trim() || !later.method?.trim() || earlier.method !== later.method)) return { kind: 'not_compared' };
  const amount = Math.round(Math.abs(later.value - earlier.value) * 100) / 100;
  if (amount === 0) return { kind: 'same' };
  return { kind: later.value > earlier.value ? 'more' : 'less', amount };
}

const strip = (r: RetestInput): RetestResult => ({
  administered_on: r.administered_on, value: r.value, shuttle: r.shuttle, method: r.method,
});

/** The pairs, with their windows' days but no training read yet (`between` parts unavailable). */
export function buildRetestPairs(results: readonly RetestInput[]): Array<RetestGroup & { windows: Array<[string, string] | null> }> {
  const byKey = new Map<string, RetestInput[]>();
  for (const r of results) {
    if (!ISO_DAY.test(r.administered_on) || !Number.isFinite(r.value)) continue;
    const key = `${r.protocol_id}|${r.side}|${r.unit}`;
    byKey.set(key, [...(byKey.get(key) ?? []), r]);
  }
  const groups: Array<RetestGroup & { windows: Array<[string, string] | null> }> = [];
  for (const rows of byKey.values()) {
    const ordered = [...rows].sort((a, b) =>
      a.administered_on.localeCompare(b.administered_on) || a.recorded_at.localeCompare(b.recorded_at)
      || a.order_id.localeCompare(b.order_id));
    const pairs: RetestPair[] = [];
    const windows: Array<[string, string] | null> = [];
    for (let i = ordered.length - 1; i > 0; i -= 1) {
      const earlier = ordered[i - 1];
      const later = ordered[i];
      const first = addDays(earlier.administered_on, 1);
      const last = addDays(later.administered_on, -1);
      windows.push(first <= last ? [first, last] : null);
      pairs.push({ earlier: strip(earlier), later: strip(later), difference: difference(earlier, later), between: null });
    }
    const head = ordered[ordered.length - 1];
    groups.push({
      protocol_id: head.protocol_id, test_name: head.test_name, kind: head.kind, side: head.side, unit: head.unit,
      results: ordered.length, pairs, windows,
    });
  }
  return groups.sort((a, b) => a.test_name.localeCompare(b.test_name) || a.side.localeCompare(b.side) || a.unit.localeCompare(b.unit));
}

const PROTOCOL_NAMES = new Map(PPBF_ASSESSMENT_PROTOCOLS.map((p) => [p.protocol_id, p.name]));

async function readResults(organizationId: string, athleteId: string): Promise<{ results: RetestInput[]; truncated: boolean }> {
  const [history, mobility] = await Promise.all([
    listAthleteAssessmentHistory(organizationId, athleteId),
    listMobilityReadings(organizationId, athleteId),
  ]);
  const results: RetestInput[] = [];
  for (const e of history.entries) {
    if (e.kind === 'skill_rating') continue;
    results.push({
      protocol_id: e.protocol_id,
      test_name: PROTOCOL_NAMES.get(e.protocol_id) ?? e.protocol_id,
      kind: e.kind,
      side: e.kind === 'timed' ? e.timing?.side ?? 'none' : 'none',
      unit: e.kind === 'jump' ? 'cm' : e.kind === 'timed' ? 's' : 'level',
      administered_on: e.administered_on,
      value: e.value,
      shuttle: e.kind === 'shuttle' ? e.shuttle : null,
      method: e.kind === 'timed' ? e.timing?.method || null : null,
      recorded_at: e.recorded_at,
      order_id: e.assessment_id,
    });
  }
  for (const m of mobility.readings) {
    results.push({
      protocol_id: m.protocol_id, test_name: m.test_name, kind: 'mobility', side: m.side, unit: m.unit,
      administered_on: m.administered_on, value: m.value, shuttle: null, method: m.method || null, recorded_at: m.recorded_at,
      order_id: m.assessment_id,
    });
  }
  return { results, truncated: history.truncated || mobility.truncated };
}

const TZ = GYM_TIME_ZONE;

/** Attempts logged per gym day and measure, for one athlete in one gym; counts only. */
export async function readAttemptDays(organizationId: string, athleteId: string, from: string, to: string) {
  return query<{ day: string; metric_kind: string; n: number }>(
    `select ((v.attempted_at at time zone '${TZ}')::date)::text as day, v.metric_kind, count(*)::int as n
     from pilot.v_training_attempts_effective v
     where v.organization_id = $1 and v.athlete_id = $2
       and v.attempted_at >= ($3::date)::timestamp at time zone '${TZ}'
       and v.attempted_at < ($4::date + 1)::timestamp at time zone '${TZ}'
     group by 1, 2`,
    [organizationId, athleteId, from, to],
  );
}

/** Holds overlapping the gym days from..to: scope and gym days only; end_day null while still on
 *  (a future expiry is not an end yet). Read-only (no expiry sweep). */
export async function readHolds(organizationId: string, athleteId: string, from: string, to: string) {
  return query<{ scope: string; placed_day: string; end_day: string | null }>(
    `select h.scope, ((h.placed_at at time zone '${TZ}')::date)::text as placed_day,
            case when least(h.lifted_at, h.expires_at) <= now()
                 then ((least(h.lifted_at, h.expires_at) at time zone '${TZ}')::date)::text end as end_day
     from pilot.training_holds h
     where h.organization_id = $1 and h.athlete_id = $2
       and (h.placed_at at time zone '${TZ}')::date <= $4::date
       and (least(h.lifted_at, h.expires_at) is null
            or (least(h.lifted_at, h.expires_at) at time zone '${TZ}')::date >= $3::date)
     order by h.placed_at`,
    [organizationId, athleteId, from, to],
  );
}

async function settle<T>(work: () => Promise<T>): Promise<T | null> {
  try {
    return await work();
  } catch (error) {
    console.error('retest training: a training read failed', error instanceof Error ? error.name : 'unknown');
    return null;
  }
}

/**
 * The rest-marks list shows a coach every live athlete of their own gym, as it shows an admin
 * (rest-marks route, organizationActionableRoster; OD-2026-10-11-007, issue #1480; COACHREACH-1).
 * The same here: the route's access gate already admits only such an athlete, so 'not_on_roster'
 * answers only one deleted since that gate, and listRestMarks keeps its own membership check.
 */
export async function readRestMarks(actor: ActorIdentity, athleteId: string, from: string, to: string) {
  if (
    actor.role === 'coach'
    && !(await organizationActionableRoster(actor.organizationId)).some((athlete) => athlete.athlete_id === athleteId)
  ) {
    return 'not_on_roster' as const;
  }
  return listRestMarks(actor, [athleteId], from, to);
}

const inWindow = (day: string, [first, last]: [string, string]) => day >= first && day <= last;
const overlaps = (start: string, end: string | null, [first, last]: [string, string]) =>
  start <= last && (end === null || end >= first);

/** ONE athlete's repeated physical tests and the training recorded between, in the caller's gym. */
export async function getRetestTraining(actor: ActorIdentity, athleteId: string): Promise<RetestTraining> {
  const organizationId = actor.organizationId;
  const { results, truncated } = await readResults(organizationId, athleteId);
  const built = buildRetestPairs(results);
  const windows = built.flatMap((g) => g.windows).filter((w): w is [string, string] => w !== null);
  if (windows.length === 0) {
    return { groups: built.map(({ protocol_id, test_name, kind, side, unit, results, pairs }) => ({ protocol_id, test_name, kind, side, unit, results, pairs })), truncated };
  }
  const from = windows.reduce((min, w) => (w[0] < min ? w[0] : min), windows[0][0]);
  const to = windows.reduce((max, w) => (w[1] > max ? w[1] : max), windows[0][1]);

  const [register, attempts, holds, marks] = await Promise.all([
    settle(() => listAthleteAttendanceDays(organizationId, athleteId, { from, to })),
    settle(() => readAttemptDays(organizationId, athleteId, from, to)),
    settle(() => readHolds(organizationId, athleteId, from, to)),
    settle(() => readRestMarks(actor, athleteId, from, to)),
  ]);

  const groups = built.map(({ windows: groupWindows, ...group }) => ({
    ...group,
    pairs: group.pairs.map((pair, index): RetestPair => {
      const w = groupWindows[index];
      if (!w) return pair;
      const days = register?.filter((d) => inWindow(d.attendance_date, w));
      const tries = attempts?.filter((a) => inWindow(a.day, w));
      const byMeasure = new Map<string, number>();
      for (const a of tries ?? []) byMeasure.set(a.metric_kind, (byMeasure.get(a.metric_kind) ?? 0) + a.n);
      return {
        ...pair,
        between: {
          first_day: w[0],
          last_day: w[1],
          days: dayCount(w[0], w[1]),
          register: days ? { status: 'read', value: {
            present: days.filter((d) => d.status === 'present').length,
            absent: days.filter((d) => d.status === 'absent').length,
            excused: days.filter((d) => d.status === 'excused').length,
          } } : { status: 'unavailable' },
          attempts: tries ? { status: 'read', value: {
            total: tries.reduce((sum, a) => sum + a.n, 0),
            by_measure: [...byMeasure].sort(([a], [b]) => a.localeCompare(b)).map(([metric_kind, count]) => ({ metric_kind, count })),
          } } : { status: 'unavailable' },
          holds: holds ? { status: 'read', value: holds
            .filter((h) => overlaps(h.placed_day, h.end_day, w))
            .map((h) => ({ scope: h.scope, first_day: h.placed_day, last_day: h.end_day })) } : { status: 'unavailable' },
          rest_marks: marks === 'not_on_roster' ? { status: 'not_on_roster' } : marks ? { status: 'read', value: marks
            .filter((m) => overlaps(m.first_day, m.last_day, w))
            .map((m) => ({ kind: m.kind, first_day: m.first_day, last_day: m.last_day })) } : { status: 'unavailable' },
        },
      };
    }),
  }));
  return { groups, truncated };
}
