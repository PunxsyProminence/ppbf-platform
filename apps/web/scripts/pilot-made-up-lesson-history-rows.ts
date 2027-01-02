// What scripts/pilot-load-made-up-lesson-history.ts writes: the made-up athletes, their coaches and reports, each athlete in one
// transaction that is kept only when the app's own engine answers "established". That file says why, and holds the guards.

import { createHash, randomUUID } from 'node:crypto';

import type { PoolClient } from 'pg';

import { addGymDays, gymDayIso, parseInstantAsGymTime } from '../src/lib/gymTime';
import { readBehaviourReadingsForEvaluation } from '../src/server/pilot/behaviourObservations';
import { readOnClient, withTransaction } from '../src/server/pilot/db';
import { lastClosedReviewPoint } from '../src/server/pilot/knowledgeLadderWriter';
import { listActiveLearningPolicies } from '../src/server/pilot/learningPolicies';
import { evaluateStoredPatternStanding, standingBars } from '../src/server/pilot/patterns/fromStore';

export const MAX_ATHLETES = 5;
/** Days back from the day of the load: ten sessions over 31 days, the last one far enough back for a lesson to start at once. */
const SESSION_DAYS_BACK = [36, 33, 29, 26, 22, 19, 15, 12, 8, 5];
/** How many of a session's six chances showed the fault: 55 of 60, so the coaches also agree on what it looks like when absent. */
const FAULTS = [5, 6, 5, 6, 5, 6, 5, 6, 6, 5];
const SETTINGS = ['session', 'open_floor', 'assessment', 'session', 'open_floor', 'assessment'];
export const REPORTS_PER_ATHLETE = SESSION_DAYS_BACK.length * SETTINGS.length * 2;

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
  constructor(readonly line: AthleteLine) { super('NOT_KEPT'); }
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

async function writeReports(client: PoolClient, organizationId: string, athleteId: string, now: Date): Promise<void> {
  for (const [index, back] of SESSION_DAYS_BACK.entries()) {
    const day = gymDayIso(addGymDays(now, -back));
    for (const [chance, setting] of SETTINGS.entries()) {
      const at = day && parseInstantAsGymTime(`${day}T18:0${chance}:00`);
      if (!at) throw new Refusal('NO_GYM_DAY');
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
            chance < FAULTS[index] ? 'occurrence' : 'counterexample', coach, at.toISOString()],
        );
      }
    }
  }
}

async function loadAthlete(client: PoolClient, organizationId: string, number: number, apply: boolean, now: Date): Promise<AthleteLine> {
  const point = lastClosedReviewPoint(now);
  if (!point) throw new Refusal('NO_REVIEW_POINT');
  const athlete = madeUpAthlete(number);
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
  if (!found) {
    await client.query(
      `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact,
                                   emergency_contact_note, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, $3, $4, 'Made-up', 'active', 'Made-up', 'Made-up', true, $5, now(), now())`,
      [organizationId, athlete.id, athlete.name, BORN, coaches[0]],
    );
    await writeReports(client, organizationId, athlete.id, now);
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
  input: { organizationId: string; athletes: number; apply: boolean; now?: Date }, say: (line: AthleteLine) => void = () => undefined,
): Promise<{ refused: string | null; lines: AthleteLine[] }> {
  const now = input.now ?? new Date();
  const refused = await withTransaction((client) => gymRefusal(client, input.organizationId));
  const lines: AthleteLine[] = [];
  for (let number = 1; !refused && number <= input.athletes; number += 1) {
    const line = await withTransaction((client) => loadAthlete(client, input.organizationId, number, input.apply, now)).catch((error): AthleteLine => {
      if (error instanceof NotKept) return error.line;
      if (error instanceof Refusal) {
        return { athlete: number, result: 'refused', reason: error.message, standing: 'none', saved_standing: 'none', first_saved_bars_in_force: null };
      }
      throw error;
    });
    lines.push(line);
    say(line);
  }
  return { refused, lines };
}
