/**
 * The reads behind "Other raw facts" (docs/current/SHADOW_IMPROVE_DESIGN.md 3.1 and 7.2; ALGO-IMPROVE slice 15a, GO on issue 3005,
 * comment 8305699818 for the PLAN 8304731565 and 8304862796). For every standing piece of work of one athlete, the last recorded first
 * (a correction is a new record): the tier change, the test-day changes, and the load with check-in flags. The three pure modules
 * (improvementRawFacts2.ts `tierMove`, improvementTestDayAndLoad.ts) decide everything that is said; this reads the rows they ask for
 * and passes their answers on.
 *
 * ONE SNAPSHOT: every read is in one REPEATABLE READ, read-only transaction, and every statement names the caller's gym. It writes
 * nothing. ACCESS IS THE CALLER'S: the route admits staff only and asks for the athlete first. Heights have a rule of their own
 * (athleteHeights.ts), asked here: who fails it gets the test days with no height, and `heights` says so.
 *
 * WHAT IS NOT PASSED ON: a saved standing is given as its tier, codes, flags and dates, and the two are compared as yes or no. Report
 * ids, bar ids, assessment ids and the stored evaluation stay here, and so does what a refusal was about: only its code leaves.
 *
 * A REFUSAL IS ONE FACT'S, A FAILED READ IS THE WHOLE ANSWER'S: a pure module that refuses answers for its own fact by code, and the
 * other two still answer. A query that fails fails the request, and is never "nothing stored".
 *
 * THE TIER AND THE LOAD ARE READ APART, and nothing takes both (8227065640). No score, no ratio, no order, never "better", and never
 * that the work caused anything.
 */

import { parseInstantAsGymTime } from '../../lib/gymTime';
import type { ActorIdentity } from './access';
import { isBuiltInProtocolId, JUMP_PROTOCOL_IDS, readStoredNumber, SHUTTLE_PROTOCOL_ID, TIMED_PROTOCOL_IDS } from './assessmentResults';
import { heightAccessibleAthleteIds } from './athleteHeights';
import { databaseNow } from './databaseClock';
import { query, queryOne, readOnClient, withTransaction } from './db';
import { type SaveFacts, type StoredPatternSave, tierMove } from './improvementRawFacts2';
import {
  type CheckInWindow, type DatedResult, type LoadCheckInRead, loadWithCheckIns, type StoredHeight, type StoredTestResult, testDayChanges,
} from './improvementTestDayAndLoad';
import { executionDeliveryFacts, listExecutions } from './interventionExecutions';
import { isKnowledgeLadderReaderEnabled } from './knowledgeLadderReader';
import { PATTERN_TIERS } from './learningPolicies';
import { MOBILITY_PREFIX } from './mobilityTests';
import type { RetestKind, RetestSide } from './retestTraining';
import { getWeeklyLoadCoverage, getWeeklySessionLoads } from './weeklySessionLoad';
import { getWellnessWindows } from './wellnessTrend';

interface Work {
  readonly organizationId: string;
  readonly athleteId: string;
  readonly sessionDays: readonly string[];
}

/** The codes of a refusal, each once. */
const codes = <Reason extends string>(refusals: readonly { readonly reason: Reason }[]): Reason[] => [...new Set(refusals.map((each) => each.reason))];

// ------------------------------------------------------------------- the tier

const saved = (save: SaveFacts) => ({
  reports_until: save.evidenceCutoff,
  saved_at: save.savedAt,
  tier: save.tier,
  standings: PATTERN_TIERS.map((tier) => ({ tier, met: save.evaluation.standings[tier].met, shortfalls: [...save.evaluation.standings[tier].shortfalls] })),
  withheld: [...save.evaluation.withheld],
  single_observer: save.evaluation.singleObserver,
});

/** Every pattern save of the athlete on these behaviours, replaced ones too: a replaced one may be the one that stood when the work began. */
async function readSaves(org: string, athleteId: string, keys: readonly string[]): Promise<StoredPatternSave[]> {
  const rows = await query<Omit<StoredPatternSave, 'evidenceCutoff' | 'createdAt'> & { evidenceCutoff: Date; createdAt: Date }>(
    `select snapshot_id::text as "snapshotId", organization_id as "organizationId", athlete_id as "athleteId", behaviour_key as "behaviourKey",
            policy_kind as "policyKind", policy_id::text as "policyId", policy_version as "policyVersion",
            calibration_policy_id::text as "calibrationPolicyId", calibration_policy_version as "calibrationPolicyVersion",
            evidence_cutoff as "evidenceCutoff", algorithm_version as "algorithmVersion", admitted_observation_ids::text[] as "admittedObservationIds",
            tier, evaluation, created_at as "createdAt", ladder_sequence::text as "ladderSequence"
       from pilot.knowledge_ladder_snapshots
      where organization_id = $1 and athlete_id = $2 and behaviour_key = any($3::text[]) and policy_kind = 'pattern_formation'`,
    [org, athleteId, [...keys]],
  );
  return rows.map((row) => ({ ...row, evidenceCutoff: row.evidenceCutoff.toISOString(), createdAt: row.createdAt.toISOString() }));
}

/** What the tier of each behaviour is read from. Null while the ladder reader is not switched on: nothing is read then. */
async function readTiers(org: string, athleteId: string, keys: readonly string[]) {
  if (!isKnowledgeLadderReaderEnabled()) return null;
  const behaviours = await query<{ behaviour_key: string; improvement_direction: string | null }>(
    'select behaviour_key, improvement_direction from pilot.behaviour_keys where organization_id = $1 and behaviour_key = any($2::text[])', [org, [...keys]],
  );
  return { directions: new Map(behaviours.map((row) => [row.behaviour_key, row.improvement_direction])), saves: await readSaves(org, athleteId, keys) };
}

function tierFact(work: Work, behaviourKey: string | null, read: Awaited<ReturnType<typeof readTiers>>, asOf: string) {
  if (behaviourKey === null) return { state: 'not_stated' as const, reasons: ['NO_BEHAVIOUR' as const], before: null, after: null };
  if (read === null) return { state: 'switched_off' as const };
  const { organizationId, athleteId } = work;
  const answer = tierMove({
    organizationId, athleteId, behaviourKey, work: { ...work, behaviourKey }, asOf, saves: read.saves.filter((save) => save.behaviourKey === behaviourKey),
    behaviour: { organizationId, behaviourKey, improvementDirection: read.directions.get(behaviourKey) ?? null },
  });
  if (answer.state === 'refused') return { state: answer.state, reasons: codes(answer.refusals) };
  const [before, after] = [answer.before && saved(answer.before), answer.after && saved(answer.after)];
  if (answer.state === 'not_stated') return { state: answer.state, reasons: [...answer.reasons], before, after };
  const { difference } = answer;
  return {
    state: answer.state,
    direction: answer.direction,
    before,
    after,
    changes: answer.changes.map(({ tier, change, side, lostBecause }) => ({ tier, change, side, lost_because: lostBecause })),
    // Whether there is any, never which or how many.
    between: {
      reports_left: difference.reportsLeft.length > 0,
      reports_joined: difference.reportsJoined.length > 0,
      newly_disputed: difference.newlyDisputed.length > 0,
      newly_uncounted_dissent: difference.newlyUncountedDissent.length > 0,
      newly_held_for_ruling_conflict: difference.newlyHeldForRulingConflict.length > 0,
      newly_unverified: difference.newlyUnverified.length > 0,
      no_longer_disputed: difference.noLongerDisputed.length > 0,
      no_longer_uncounted_dissent: difference.noLongerUncountedDissent.length > 0,
      no_longer_held_for_ruling_conflict: difference.noLongerHeldForRulingConflict.length > 0,
      no_longer_unverified: difference.noLongerUnverified.length > 0,
      pattern_bar_changed: difference.patternBarChanged,
      calibration_bar_changed: difference.calibrationBarChanged,
      engine_changed: difference.algorithmChanged,
    },
  };
}

// --------------------------------------------------------------- the test days

interface ResultRow {
  assessment_id: string;
  protocol_id: string;
  protocol_version: number | null;
  test_name: string | null;
  result: Record<string, unknown> | null;
  administered_on: string;
  created_at: Date;
}

const has = (ids: readonly string[], id: string): boolean => ids.includes(id);
const kindOf = (protocolId: string): RetestKind | null => (has(JUMP_PROTOCOL_IDS, protocolId) ? 'jump' : protocolId === SHUTTLE_PROTOCOL_ID ? 'shuttle'
  : has(TIMED_PROTOCOL_IDS, protocolId) ? 'timed' : protocolId.startsWith(MOBILITY_PREFIX) ? 'mobility' : null);

/** One stored result as retestTraining.ts readResults gives it, with its protocol version. The table has no unit but a mobility test's. */
function testResult(org: string, athleteId: string, row: ResultRow, kind: RetestKind): StoredTestResult {
  const result = row.result ?? {};
  const sided = kind === 'timed' || kind === 'mobility';
  return {
    organizationId: org, athleteId, protocolVersion: row.protocol_version,
    result: {
      protocol_id: row.protocol_id, test_name: row.test_name ?? row.protocol_id, kind, administered_on: row.administered_on,
      side: sided && (result.side === 'left' || result.side === 'right') ? result.side : 'none' satisfies RetestSide,
      unit: kind === 'jump' ? 'cm' : kind === 'timed' ? 's' : kind === 'shuttle' ? 'level' : String(result.unit ?? ''),
      value: readStoredNumber(kind === 'shuttle' ? result.level : result.value),
      shuttle: kind === 'shuttle' ? readStoredNumber(result.shuttle) : null,
      method: sided ? String(result.method ?? '') || null : null,
      recorded_at: row.created_at.toISOString(), order_id: row.assessment_id,
    },
  };
}

/** Every dated result, with no limit: a list cut at its newest would say there is none before the work. */
async function readTestDays(actor: ActorIdentity, athleteId: string) {
  const org = actor.organizationId;
  const rows = await query<ResultRow>(
    `select a.assessment_id, a.protocol_id, a.protocol_version, p.name as test_name, a.result, a.administered_on::text as administered_on, a.created_at
       from pilot.assessments a
       left join pilot.assessment_protocols p
         on p.organization_id = a.organization_id and p.protocol_id = a.protocol_id and p.protocol_version = a.protocol_version
      where a.organization_id = $1 and a.athlete_id = $2 and a.administered_on is not null and a.protocol_id is not null
      order by a.administered_on desc, a.created_at desc, a.assessment_id`,
    [org, athleteId],
  );
  const results: StoredTestResult[] = [];
  const names = new Map<string, string>();
  const leftOut = new Map<string, number>();
  for (const row of rows) {
    if (!names.has(row.protocol_id)) names.set(row.protocol_id, row.test_name ?? row.protocol_id);
    const kind = kindOf(row.protocol_id);
    if (kind !== null) results.push(testResult(org, athleteId, row, kind));
    // A skill rating is a coach's judgment and no test (3.1). Any other test is one the comparison does not know (8253935435).
    else if (!isBuiltInProtocolId(row.protocol_id)) leftOut.set(row.protocol_id, (leftOut.get(row.protocol_id) ?? 0) + 1);
  }
  const permitted = (await heightAccessibleAthleteIds(actor, [athleteId])).has(athleteId);
  // Newest first, as the app's own reader orders them (athleteHeights.ts listRows), and all of them.
  const heights = !permitted ? [] : (await query<{ height_id: string; measured_on: string; height_cm: string; recorded_at: Date; supersedes_height_id: string | null }>(
    `select height_id::text as height_id, measured_on::text as measured_on, height_cm::text as height_cm, recorded_at, supersedes_height_id::text as supersedes_height_id
       from pilot.athlete_heights where organization_id = $1 and athlete_id = $2 order by measured_on desc, recorded_at desc`, [org, athleteId],
  )).map((row): StoredHeight => ({
    organizationId: org, athleteId, heightId: row.height_id, measuredOn: row.measured_on, heightCm: Number(row.height_cm),
    recordedAt: row.recorded_at.toISOString(), supersedesHeightId: row.supersedes_height_id,
  }));
  return {
    results, names, heights, permitted,
    leftOut: [...leftOut].sort(([a], [b]) => a.localeCompare(b)).map(([protocol_id, count]) => ({ protocol_id, test_name: names.get(protocol_id)!, results: count })),
  };
}

const dated = (result: DatedResult) => ({
  day: result.day, value: result.value, shuttle: result.shuttle, unit: result.unit, method: result.method, protocol_version: result.protocolVersion,
  height: result.height && { height_cm: result.height.heightCm, measured_on: result.height.measuredOn },
});

function testDayFact(work: Work, read: Awaited<ReturnType<typeof readTestDays>>, asOf: string) {
  const answer = testDayChanges({ organizationId: work.organizationId, athleteId: work.athleteId, work, results: read.results, heights: read.heights, asOf });
  if (answer.state === 'refused') return { state: answer.state, reasons: codes(answer.refusals) };
  if (answer.state === 'not_stated') return { state: answer.state, reasons: [...answer.reasons] };
  return {
    state: answer.state,
    first_session_day: answer.firstSessionDay,
    last_session_day: answer.lastSessionDay,
    tests: answer.groups.map((group) => ({
      protocol_id: group.protocolId, test_name: read.names.get(group.protocolId)!, side: group.side, kind: group.kind,
      before: group.before.map(dated), after: group.after.map(dated), during_days: [...group.duringDays], later_days: [...group.laterDays],
      difference: group.difference, reasons: [...group.reasons],
    })),
  };
}

// -------------------------------------------------------- the load and check-ins

/**
 * The weeks that end on a gym day, read at its last moment: the two weekly reads, the check-in windows and the day's open sessions. Null for
 * a stored day with no such moment: the form and the table take any calendar day, one in the year 26 too.
 */
async function readLoadEndingOn(org: string, athleteId: string, lastDay: string, readAt: string): Promise<LoadCheckInRead | null> {
  const at = parseInstantAsGymTime(`${lastDay}T23:59:59.999`);
  if (at === null) return null;
  const open = await queryOne<{ n: number }>(
    'select count(*)::int as n from pilot.sessions where organization_id = $1 and athlete_id = $2 and date = $3::date and completed_flag = false', [org, athleteId, lastDay],
  );
  return {
    organizationId: org, asOf: at.toISOString(), readAt, openSessions: open!.n,
    loads: await getWeeklySessionLoads(org, [athleteId], at), coverage: await getWeeklyLoadCoverage(org, [athleteId], at),
    wellness: await getWellnessWindows(org, [athleteId], at),
  };
}

const window = (read: CheckInWindow) => ({ from_day: read.fromDay, to_day: read.toDay, average: read.average, count: read.count });

function loadFact(work: Work, read: LoadCheckInRead | null | undefined) {
  if (read === undefined) return { state: 'not_stated' as const, reasons: ['NO_SESSION_DAYS' as const] };
  if (read === null) return { state: 'refused' as const, reasons: ['UNREADABLE_SESSION_DAY' as const] };
  const answer = loadWithCheckIns({ organizationId: work.organizationId, athleteId: work.athleteId, work, read });
  if (answer.state === 'refused') return { state: answer.state, reasons: codes(answer.refusals) };
  if (answer.state === 'not_stated') return { state: answer.state, reasons: [...answer.reasons] };
  const began = answer.workBeganBeforeWeeks;
  return {
    state: answer.state,
    last_session_day: answer.lastSessionDay,
    work_began_before_weeks: began && { first_session_day: began.firstSessionDay, first_week_day: began.firstWeekDay },
    weeks: answer.weeks.map((week) => ({
      from_day: week.fromDay, to_day: week.toDay, attended: week.attended, rated: week.rated, marked_days: week.markedDays, status: week.status, load: week.load,
    })),
    check_ins: answer.checkIns.map(({ item, state, reason, recent, prior }) => ({ item, state, reason, recent: window(recent), prior: window(prior) })),
  };
}

// ---------------------------------------------------------------- the answer

/** The facts of every standing piece of work, or null when the athlete is not live in the caller's gym. */
export async function readOtherRawFacts(actor: ActorIdentity, athleteId: string) {
  return withTransaction(async (client) => {
    await client.query('set transaction isolation level repeatable read, read only');
    return readOnClient(client, async () => {
      const org = actor.organizationId;
      if (!await queryOne('select 1 as live from pilot.athletes where organization_id = $1 and athlete_id = $2 and deleted_at is null', [org, athleteId])) return null;
      const asOf = (await databaseNow()).toISOString();
      const rows = await listExecutions(org, athleteId);
      // listExecutions reads the whole gym for a falsy athlete id: every row must be this athlete's.
      if (rows.some((row) => row.athlete_id !== athleteId)) throw new Error('executions_not_this_athlete');
      const keyOf = new Map((await query<{ protocol_id: string; behaviour_key: string | null }>(
        'select protocol_id, behaviour_key from pilot.intervention_protocols where organization_id = $1 and protocol_id = any($2::text[])',
        [org, [...new Set(rows.map((row) => row.protocol_id))]],
      )).map((row) => [row.protocol_id, row.behaviour_key]));
      const tiers = await readTiers(org, athleteId, [...new Set([...keyOf.values()].filter((key) => key !== null))]);
      const tests = await readTestDays(actor, athleteId);
      const loads = new Map<string, LoadCheckInRead | null>();
      const pieces = [];
      for (const row of rows) {
        const work = { organizationId: org, athleteId, sessionDays: executionDeliveryFacts(row).sessionDays };
        const behaviourKey = keyOf.get(row.protocol_id) ?? null;
        const lastDay = [...work.sessionDays].sort().at(-1);
        if (lastDay !== undefined && !loads.has(lastDay)) loads.set(lastDay, await readLoadEndingOn(org, athleteId, lastDay, asOf));
        pieces.push({
          execution_id: row.execution_id,
          // Work still in progress can get a later day, and then its "after" moves.
          status: row.status,
          behaviour_key: behaviourKey,
          tier: tierFact(work, behaviourKey, tiers, asOf),
          test_days: testDayFact(work, tests, asOf),
          load: loadFact(work, lastDay === undefined ? undefined : loads.get(lastDay)),
        });
      }
      return { heights: tests.permitted ? 'read' as const : 'HEIGHT_NOT_PERMITTED' as const, tests_left_out: tests.leftOut, pieces };
    });
  });
}

export type OtherRawFactsAnswer = NonNullable<Awaited<ReturnType<typeof readOtherRawFacts>>>;
