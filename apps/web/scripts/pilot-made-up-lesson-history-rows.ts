// What scripts/pilot-load-made-up-lesson-history.ts writes, each athlete in one transaction. `history`: the made-up athletes, their
// coaches and reports, kept only when the app's own engine answers "established". `after-lesson`: the five sessions after the lesson a
// person recorded for each. That file says why, and holds the guards.

import { createHash, randomUUID } from 'node:crypto';

import type { PoolClient } from 'pg';

import { addGymDays, gymDayIso, parseInstantAsGymTime } from '../src/lib/gymTime';
import { readBehaviourReadingsForEvaluation } from '../src/server/pilot/behaviourObservations';
import { readOnClient, withTransaction } from '../src/server/pilot/db';
import { lastClosedReviewPoint } from '../src/server/pilot/knowledgeLadderWriter';
import { listActiveLearningPolicies } from '../src/server/pilot/learningPolicies';
import { busiestWeek, LESSON_TESTED_RANGE } from '../src/server/pilot/lessonTestedRange';
import { evaluateStoredPatternStanding, standingBars } from '../src/server/pilot/patterns/fromStore';

export const MAX_ATHLETES = 5;
export const PARTS = ['history', 'after-lesson'] as const;
export type Part = (typeof PARTS)[number];
/** Days back from the day of the load: ten sessions over 31 days, the last one far enough back for a lesson to start at once. */
const SESSION_DAYS_BACK = [36, 33, 29, 26, 22, 19, 15, 12, 8, 5];
/** How many of a session's six chances showed the fault: 55 of 60, so the coaches also agree on what it looks like when absent. */
const FAULTS = [5, 6, 5, 6, 5, 6, 5, 6, 6, 5];
const SETTINGS = ['session', 'open_floor', 'assessment', 'session', 'open_floor', 'assessment'];
/** Days from the first session after the lesson: as many as a lesson is judged on, and no three in any seven days (lessonTestedRange.ts). */
const DAYS_AFTER_FIRST = [0, 2, 7, 9, 14];
export const REPORTS_PER_ATHLETE: Record<Part, number> = {
  history: SESSION_DAYS_BACK.length * SETTINGS.length * 2, 'after-lesson': DAYS_AFTER_FIRST.length * SETTINGS.length * 2,
};
const DAY_MS = 24 * 60 * 60 * 1000;

const BEHAVIOUR = { key: 'bk_made_up_lead_hand', label: 'Made-up: lead hand drops after the jab', skill: 'SK-JAB-01', direction: 'decrease' };
/** An adult on any day this can run. */
const BORN = '1994-03-01';

/** An account id is unique across gyms, so these carry a mark of the gym; nobody can sign in as them. */
export const madeUpCoaches = (organizationId: string): [string, string] => {
  const gym = createHash('sha256').update(organizationId).digest('hex').slice(0, 8);
  return [`made-up-coach-a-${gym}`, `made-up-coach-b-${gym}`];
};
/**
 * The names are one word each, and the number has two figures: when a deleted person is purged, every word of their name with three
 * letters or more is blanked in the whole gym's notes (namePattern, pilot-cleanup-deleted-data.mjs), and "athlete" is in many.
 */
export const madeUpAthlete = (number: number) => ({ id: `made-up-athlete-${number}`, name: `Madeupathlete 0${number}` });
export const MADE_UP_BEHAVIOUR_KEY = BEHAVIOUR.key;

/** A refusal by name: only these, and failureCode's, reach the public log. */
class Refusal extends Error {}
/** Thrown to roll back an athlete whose rows are not to be kept; carries what the run says about them. */
class NotKept extends Error {
  constructor(readonly line: AthleteLine | AfterLessonLine) { super('NOT_KEPT'); }
}

export interface AthleteLine {
  readonly athlete: number;
  readonly result: 'loaded' | 'would_load' | 'already_there' | 'refused';
  readonly reason?: string;
  /** The engine's answer from this athlete's reports: a tier, or none. */
  readonly standing: string;
  /** The tier the nightly save has stored, or none. */
  readonly saved_standing: string;
  /**
   * Whether both bars of the first saved "established" standing are still in force; null when none is saved. A lesson begun under
   * that standing can carry a label only while they are (knowledge_ladder_established_when_begun, lesson_start migration). One begun
   * after a later save stands on that one's bars, and this does not speak of it.
   */
  readonly first_saved_bars_in_force: boolean | null;
}

/** What `after-lesson` says of an athlete. The gym days of the first and the last of the five sessions; null while no lesson gives them. */
export interface AfterLessonLine extends Pick<AthleteLine, 'athlete' | 'result' | 'reason'> {
  readonly first_session: string | null;
  readonly fifth_session: string | null;
}

/** Inserts the row unless its key is there; then the row that is there must say the same. */
async function ensure(client: PoolClient, table: string, key: Record<string, unknown>, rest: Record<string, unknown>): Promise<void> {
  const row = { ...key, ...rest };
  const names = Object.keys(row);
  const inserted = await client.query(
    `insert into pilot.${table} (${names.join(', ')}) values (${names.map((_, index) => `$${index + 1}`).join(', ')})
     on conflict (${Object.keys(key).join(', ')}) do nothing`,
    Object.values(row),
  );
  if (inserted.rowCount === 1) return;
  const same = await client.query(
    `select 1 from pilot.${table} where ${names.map((name, index) => `${name}::text is not distinct from $${index + 1}::text`).join(' and ')}`,
    Object.values(row).map((value) => (value === null ? null : String(value))),
  );
  if (same.rowCount !== 1) throw new Refusal('MADE_UP_ID_HOLDS_SOMETHING_ELSE');
}

interface Session { readonly day: string; readonly faults: number }
/** The gym day so many days after that of a time. */
const dayFrom = (from: Date, days: number): string => {
  const day = gymDayIso(addGymDays(from, days));
  if (!day) throw new Refusal('NO_GYM_DAY');
  return day;
};
/** When a session's chance is reported: six in the evening and the five minutes after it. */
const timeOf = (day: string, chance: number): Date => {
  const at = parseInstantAsGymTime(`${day}T18:0${chance}:00`);
  if (!at) throw new Refusal('NO_GYM_DAY');
  return at;
};

async function writeReports(client: PoolClient, organizationId: string, athleteId: string, sessions: readonly Session[]): Promise<void> {
  for (const { day, faults } of sessions) {
    for (const [chance, setting] of SETTINGS.entries()) {
      const at = timeOf(day, chance);
      const episode = `ep:${randomUUID()}`;
      // The columns and values behaviourObservations.ts files for a coach's own report of a moment; its own writer commits
      // each report by itself, so it cannot be rolled back with the athlete. The suite compares the two rows.
      for (const coach of madeUpCoaches(organizationId)) {
        await client.query(
          `insert into pilot.behaviour_observations
             (organization_id, athlete_id, behaviour_key, episode_id, session_key, task_context_key, task_constraint, fatigue_context,
              polarity, attribution_target, attribution_certainty, source_type, source_quality, interpretation, observer_account_id,
              author_role, note, observed_at)
           values ($1, $2, $3, $4, $5, $6, 'live', 'unknown', $7, 'athlete', 'probable', 'coach_tag', 'moderate', 'human_observed', $8,
                   'coach', '', $9)`,
          [organizationId, athleteId, BEHAVIOUR.key, episode, `day:${day}`, `context:${setting}`,
            chance < faults ? 'occurrence' : 'counterexample', coach, at.toISOString()],
        );
      }
    }
  }
}

/** The made-up coaches and behaviour, inserted or as they were; and whether the made-up athlete is there. */
async function readyGym(client: PoolClient, organizationId: string, athlete: ReturnType<typeof madeUpAthlete>): Promise<boolean> {
  const coaches = madeUpCoaches(organizationId);
  const gym = { organization_id: organizationId };
  for (const [index, coach] of coaches.entries()) {
    await ensure(client, 'accounts', { account_id: coach }, {
      ...gym, role: 'coach', active_flag: true, login_email: null, pin_hash: null, password_hash: null, microsoft_oid: null,
    });
    await ensure(client, 'organization_memberships', { account_id: coach, ...gym }, { role: 'coach', active_flag: true });
    // Without a name of their own, a screen would sign their reports "Your coach"; with it, "Coach Madeup A".
    await ensure(client, 'account_profiles', { ...gym, account_id: coach }, { staff_display_name: `Madeup ${'AB'[index]}` });
  }
  await ensure(client, 'behaviour_keys', { ...gym, behaviour_key: BEHAVIOUR.key }, {
    label: BEHAVIOUR.label, skill_id: BEHAVIOUR.skill, improvement_direction: BEHAVIOUR.direction, status: 'active', created_by_account_id: coaches[0],
  });
  const there = await client.query(
    'select full_name, dob::text as dob, deleted_at from pilot.athletes where organization_id = $1 and athlete_id = $2', [organizationId, athlete.id],
  );
  const found = there.rows[0];
  if (found && (found.full_name !== athlete.name || found.dob !== BORN || found.deleted_at)) throw new Refusal('MADE_UP_ID_HOLDS_SOMETHING_ELSE');
  return Boolean(found);
}

async function loadAthlete(client: PoolClient, organizationId: string, number: number, apply: boolean, now: Date): Promise<AthleteLine> {
  const point = lastClosedReviewPoint(now);
  if (!point) throw new Refusal('NO_REVIEW_POINT');
  const athlete = madeUpAthlete(number);
  const found = await readyGym(client, organizationId, athlete);
  if (!found) {
    await client.query(
      `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact,
                                   emergency_contact_note, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, $3, $4, 'Made-up', 'active', 'Made-up', 'Made-up', true, $5, now(), now())`,
      [organizationId, athlete.id, athlete.name, BORN, madeUpCoaches(organizationId)[0]],
    );
    await writeReports(client, organizationId, athlete.id, SESSION_DAYS_BACK.map((back, index) => ({ day: dayFrom(now, -back), faults: FAULTS[index] })));
  }

  // The nightly save's own read and engine, at the review point it would use now.
  const { evaluation } = evaluateStoredPatternStanding({
    organizationId, athleteId: athlete.id, behaviourKey: BEHAVIOUR.key, asOf: point.asOf,
    activePolicies: await readOnClient(client, () => listActiveLearningPolicies(organizationId)),
    gymReadings: await readBehaviourReadingsForEvaluation(client, organizationId, BEHAVIOUR.key),
  });
  const saved = await client.query<{ tier: string | null; current: boolean; bars_in_force: boolean }>(
    `select s.tier,
            not exists (select 1 from pilot.knowledge_ladder_supersessions x
                         where x.organization_id = s.organization_id and x.superseded_snapshot_id = s.snapshot_id) as current,
            (select count(*) = 2 from pilot.learning_policies p where p.organization_id = s.organization_id and p.status = 'active'
                and p.policy_id in (s.policy_id, s.calibration_policy_id)) as bars_in_force
       from pilot.knowledge_ladder_snapshots s
      where s.organization_id = $1 and s.athlete_id = $2 and s.behaviour_key = $3 and s.policy_kind = 'pattern_formation'
      order by s.ladder_sequence`,
    [organizationId, athlete.id, BEHAVIOUR.key],
  );
  const said = {
    athlete: number, standing: evaluation?.tier ?? 'none', saved_standing: saved.rows.filter((row) => row.current).at(-1)?.tier ?? 'none',
    first_saved_bars_in_force: saved.rows.find((row) => row.tier === 'established')?.bars_in_force ?? null,
  };
  if (found) return { ...said, result: 'already_there' };
  if (said.standing !== 'established') throw new NotKept({ ...said, result: 'refused', reason: 'NOT_ESTABLISHED' });
  if (!apply) throw new NotKept({ ...said, result: 'would_load' });
  return { ...said, result: 'loaded' };
}

interface Lesson {
  on_behaviour: boolean; status: string; adherence: string; actual_start: Date | null; actual_end: Date | null; decision_id: string | null;
  setting: string | null; established: boolean;
}

/**
 * The five sessions after the athlete's one lesson on the made-up behaviour, none showing the fault. Reports cannot be taken back, so each
 * thing that would leave the lesson without its label is asked first, by the app's own rule where it has one. What can still change is not
 * asked: the coach's review, and the lesson bar.
 */
async function loadAfterLesson(client: PoolClient, organizationId: string, number: number, apply: boolean, now: Date): Promise<AfterLessonLine> {
  const athlete = madeUpAthlete(number);
  if (!await readyGym(client, organizationId, athlete)) throw new Refusal('ATHLETE_NOT_LOADED');
  // Counted as the judging counts them (readExecutions, lessonEvaluator.ts): every version but a replaced one, one that names no behaviour too.
  const { rows: lessons } = await client.query<Lesson>(
    `select p.behaviour_key is not null as on_behaviour, e.status, e.adherence, e.actual_start, e.actual_end, e.decision_id,
            e.trained_task_context_key as setting, pilot.knowledge_ladder_established_when_begun(e.organization_id, e.execution_id) as established
       from pilot.intervention_executions e
       join pilot.intervention_protocols p on p.organization_id = e.organization_id and p.protocol_id = e.protocol_id
      where e.organization_id = $1 and e.athlete_id = $2 and e.status <> 'superseded' and (p.behaviour_key = $3 or p.behaviour_key is null)`,
    [organizationId, athlete.id, BEHAVIOUR.key],
  );
  if (lessons.length !== 1) throw new Refusal(lessons.length === 0 ? 'NO_LESSON' : 'MORE_THAN_ONE_LESSON');
  const [lesson] = lessons;
  const { actual_start: start, actual_end: end } = lesson;
  if (!(start instanceof Date)) throw new Refusal('LESSON_HAS_NO_START');
  // On the day it began when six in the evening is still to come, else the next day.
  const first = start < timeOf(dayFrom(start, 0), 0) ? 0 : 1;
  const sessions = DAYS_AFTER_FIRST.map((days) => ({ day: dayFrom(start, first + days), faults: 0 }));
  const fifth = sessions.at(-1)!.day;
  const said = { athlete: number, first_session: sessions[0].day, fifth_session: fifth };

  const { rows: reports } = await client.query<{ session_key: string; observed_at: Date; observer_account_id: string; polarity: string }>(
    `select session_key, observed_at, observer_account_id, polarity from pilot.behaviour_observations
      where organization_id = $1 and athlete_id = $2 and behaviour_key = $3`, [organizationId, athlete.id, BEHAVIOUR.key],
  );
  // From the morning of the lesson on: one from before it that day would be in the first of these sessions.
  const since = reports.filter((report) => gymDayIso(report.observed_at)! >= dayFrom(start, 0));
  const named = (day: string, at: Date, coach: string, polarity: string): string => JSON.stringify([day, at.getTime(), coach, polarity]);
  const own = new Set(sessions.flatMap(({ day }) => SETTINGS.flatMap((_, chance) => madeUpCoaches(organizationId).map((coach) => (
    named(`day:${day}`, timeOf(day, chance), coach, 'counterexample'))))));
  const isOwn = since.every((report) => own.has(named(report.session_key, report.observed_at, report.observer_account_id, report.polarity)));
  if (since.length === own.size && isOwn) return { ...said, result: 'already_there' };

  const coded = [...reports.map((report) => ({ sessionId: report.session_key, observedAt: report.observed_at.toISOString() })),
    ...sessions.map(({ day }) => ({ sessionId: `day:${day}`, observedAt: timeOf(day, 0).toISOString() }))];
  const fifthAt = timeOf(fifth, 0);
  const refusals: readonly (readonly [boolean, string])[] = [
    [!lesson.on_behaviour, 'LESSON_NAMES_NO_BEHAVIOUR'],
    [lesson.decision_id === null, 'LESSON_HAS_NO_DECISION'],
    [!SETTINGS.some((setting) => lesson.setting === `context:${setting}`), 'LESSON_SETTING_NOT_IN_THE_REPORTS'],
    [lesson.status !== 'completed' || end === null, 'LESSON_NOT_FINISHED'],
    [lesson.adherence !== 'delivered_as_planned', 'LESSON_NOT_DELIVERED_AS_PLANNED'],
    // What it showed has to hold a day after it ended (retentionWindowDays, lessonPolicyApprovedV2.ts), on a day it is judged on.
    [end !== null && end.getTime() > fifthAt.getTime() - DAY_MS, 'LESSON_ENDED_TOO_LATE'],
    [!lesson.established, 'NOT_ESTABLISHED_WHEN_THE_LESSON_BEGAN'],
    [since.length > 0, 'REPORTS_SINCE_THE_LESSON'],
    [busiestWeek(coded, new Date(0).toISOString(), fifthAt.toISOString()) > LESSON_TESTED_RANGE.maximumSessionsInAWeek, 'MORE_THAN_TWO_SESSIONS_IN_SEVEN_DAYS'],
    // Last, so that a dry run before that day says that everything else is as it has to be.
    [timeOf(fifth, SETTINGS.length - 1) > now, 'FIFTH_SESSION_NOT_OVER_YET'],
  ];
  const refused = refusals.find(([is]) => is);
  if (refused) throw new NotKept({ ...said, result: 'refused', reason: refused[1] });
  await writeReports(client, organizationId, athlete.id, sessions);
  if (!apply) throw new NotKept({ ...said, result: 'would_load' });
  return { ...said, result: 'loaded' };
}

/** The gym is there and active, and both bars its standings need are in force; else why not. Read only. */
async function gymRefusal(client: PoolClient, organizationId: string): Promise<string | null> {
  const gym = await client.query('select status from pilot.organizations where organization_id = $1', [organizationId]);
  if (gym.rows[0]?.status !== 'active') return 'NO_SUCH_ACTIVE_GYM';
  const { bars, notEvaluated } = standingBars(await readOnClient(client, () => listActiveLearningPolicies(organizationId)));
  if (!bars.pattern && !bars.calibration) return 'PATTERN_AND_CALIBRATION_BARS_NOT_IN_FORCE';
  if (!bars.pattern) return 'PATTERN_BAR_NOT_IN_FORCE';
  if (!bars.calibration) return 'CALIBRATION_BAR_NOT_IN_FORCE';
  return notEvaluated?.toUpperCase() ?? null;
}

/** The work, with no check of the target: its one caller, the script, makes both checks first. */
export async function loadMadeUpLessonHistory(
  input: { organizationId: string; athletes: number; apply: boolean; part?: Part; now?: Date }, say: (line: AthleteLine | AfterLessonLine) => void = () => undefined,
): Promise<{ refused: string | null; lines: (AthleteLine | AfterLessonLine)[] }> {
  const { part = 'history', now = new Date() } = input;
  const [loadOne, nothing] = part === 'history' ? [loadAthlete, { standing: 'none', saved_standing: 'none', first_saved_bars_in_force: null }] as const
    : [loadAfterLesson, { first_session: null, fifth_session: null }] as const;
  const refused = await withTransaction((client) => gymRefusal(client, input.organizationId));
  const lines: (AthleteLine | AfterLessonLine)[] = [];
  for (let number = 1; !refused && number <= input.athletes; number += 1) {
    const line = await withTransaction<AthleteLine | AfterLessonLine>((client) => loadOne(client, input.organizationId, number, input.apply, now)).catch((error) => {
      if (error instanceof NotKept) return error.line;
      if (error instanceof Refusal) return { athlete: number, result: 'refused' as const, reason: error.message, ...nothing };
      throw error;
    });
    lines.push(line);
    say(line);
  }
  return { refused, lines };
}
