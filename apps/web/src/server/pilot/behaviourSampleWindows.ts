import {
  POLARITIES,
  TASK_CONSTRAINTS,
  recordBehaviourObservation,
  reportPlaceFor,
  windowEpisodeId,
  type ContextRef,
} from './behaviourObservations';
import { query, withTransaction } from './db';
import { ForbiddenError, ValidationError } from './errors';

// PATTERN-1d (lane PATTERN-1; PunxsyProminence/ppbf-platform#2082): a SAMPLED
// WINDOW (OD-2026-11-21-004 LL-Q1, "Sampled window"; Overwatch Q2 A, Q3 A, Q5 A,
// Q7 A, Q8 A). In a live class a coach opens a window on one athlete and one
// behaviour, in one drill or context, sets the task constraint once and a
// number of chances (ten unless set), and taps shown / not shown per chance.
//
// Every tap is a behaviour report written by the existing writer, with its
// presence, drill and revision checks, and its episode fixed by window and
// chance (behaviourObservations.ts windowEpisodeId): a second coach who taps
// the same chance codes the same attempt, and a coach's second tap of a chance
// revises their first ("Change last tap", Q8 A). A tap says nothing about
// whose fault it was, so it records that as unsaid (Q3 A). Through these
// functions a coach reads back only their own taps, and a tap returns nothing
// of anyone else's; a joining coach learns only the chance the count stands
// at, and the reports route leaves out an open window's taps
// (listBehaviourObservations): a second coach joins blind (Q2 A; Overwatch
// 7084899452 points 1 and 2).
//
// Staff only, like the reports (privacyTiers.ts): opening and tapping by the
// table guards, closing and reading by an active staff membership of this gym
// checked here. The callers are the staff window routes, app/api/pilot/coach/
// behaviour-windows (PATTERN-1e-3), which take every account id from the
// session. A window is opened only on a live run (Overwatch 7086220125), and a
// settling run closes its open windows (sessionScriptRuns.ts, PATTERN-1e-2), as a presence mark
// taken back closes that athlete's on its run (sessionRunAthletes.ts, W3-WINDOWS).

export const DEFAULT_WINDOW_CHANCES = 10;
export const MAX_WINDOW_CHANCES = 50;

export interface BehaviourWindowRow {
  window_id: string;
  athlete_id: string;
  behaviour_key: string;
  run_id: string;
  context_kind: 'drill' | 'block' | 'context';
  context_id: string;
  task_constraint: string;
  chances: number;
  opened_by_account_id: string | null;
  opened_by_role: string;
  opened_at: string;
  closed_at: string | null;
}

const FIELDS = `window_id, athlete_id, behaviour_key, run_id, context_kind, context_id, task_constraint, chances,
  opened_by_account_id, opened_by_role, opened_at, closed_at`;

const REFUSALS: Record<string, string> = {
  pilot_behaviour_windows_live_athlete: 'That athlete is not on this gym\'s roster.',
  pilot_behaviour_windows_opener_of_this_gym: 'Only staff of this gym can open a window.',
  pilot_behaviour_windows_role_check: 'Only staff of this gym can open a window.',
  pilot_behaviour_windows_present_on_run: 'That athlete is not marked present in that session run.',
  pilot_behaviour_windows_context_of_this_gym: 'That drill or session block is not in this gym.',
  pilot_behaviour_windows_active_key: 'That behaviour name is not on the active list.',
};

/**
 * An open window this athlete cannot be tapped in blocks a new one until its session settles or its coach closes it.
 * Since W3-WINDOWS a take-back closes such windows, so this is left for ones opened before that shipped.
 */
export const STALE_WINDOW = 'This athlete has an open window for this behaviour in another session where they are no longer marked present. '
  + 'It ends when that session is settled or its coach closes it.';

/** Ten unless the coach says otherwise; a whole number from 1 to 50 (Q7 A). */
export function windowChances(value: unknown): number {
  if (value === undefined) return DEFAULT_WINDOW_CHANCES;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > MAX_WINDOW_CHANCES) {
    throw new ValidationError(`A window has 1 to ${MAX_WINDOW_CHANCES} chances.`);
  }
  return value;
}

/** The drill or context a window is about, as the writer takes it. */
export function contextOf(row: Pick<BehaviourWindowRow, 'context_kind' | 'context_id'>): ContextRef {
  if (row.context_kind === 'drill') return { drillId: row.context_id };
  if (row.context_kind === 'block') return { blockId: row.context_id };
  return { attemptContext: row.context_id };
}

/**
 * Opens a window, or, when this athlete already has one open on this behaviour in the gym, returns
 * that one to join (its own task, context and chances, whatever was asked), so no second count starts.
 */
export async function openBehaviourWindow(input: {
  organizationId: string;
  athleteId: string;
  behaviourKey: string;
  runId: string;
  context: ContextRef;
  taskConstraint: string;
  chances?: number;
  openedByAccountId: string;
  openedByRole: string;
}): Promise<BehaviourWindowRow> {
  if (!(TASK_CONSTRAINTS as readonly string[]).includes(input.taskConstraint)) {
    throw new ValidationError(`taskConstraint must be one of: ${TASK_CONSTRAINTS.join(', ')}.`);
  }
  const chances = windowChances(input.chances);
  const [contextKind, contextId] = 'drillId' in input.context ? ['drill', input.context.drillId]
    : 'blockId' in input.context ? ['block', input.context.blockId]
      : ['context', input.context.attemptContext];
  try {
    return await withTransaction(async (client) => {
      // READ COMMITTED, set here and not assumed (withTransaction sends a plain BEGIN): the
      // already-open select below must see a window committed while this open waited on the lock.
      await client.query('set transaction isolation level read committed');
      // A window belongs to a live class (Overwatch 7086220125). The run row is
      // held for share until the window commits: a settle (which updates it)
      // waits for this open, or this open waits for the settle and then finds
      // the run ended, so no window is opened that its run's settle cannot
      // close. The run before the presence mark, as the presence writer takes them.
      const run = await client.query<{ run_state: string | null }>(
        `select run_state from pilot.session_script_runs
          where organization_id = $1 and run_id = $2
          for share`,
        [input.organizationId, input.runId],
      );
      if (run.rows.length === 0) throw new ValidationError('That session run is not in this gym.');
      if (run.rows[0].run_state !== 'in_progress') throw new ValidationError('That session run has ended.');
      // One open window per athlete and behaviour in the gym (Overwatch 7088669068; 7090923249 A):
      // paired judgments need one shared count. Two opens share the run row (for share), so it does
      // not order them, and the athlete may be on another live run; this key's lock does, always
      // taken after the run row. The presence check comes first, so a caller refused for an athlete
      // not present learns nothing of another window.
      await client.query(
        `select pg_advisory_xact_lock(hashtextextended('pilot.behaviour_windows|' || $1 || '|' || $2 || '|' || $3, 0))`,
        [input.organizationId, input.athleteId, input.behaviourKey],
      );
      // The writer's own checks: the run is this gym's, the athlete is marked
      // present on it, and the drill or block was part of it (Q5 A).
      await reportPlaceFor(client, {
        organizationId: input.organizationId, athleteId: input.athleteId, session: { runId: input.runId }, context: input.context,
      });
      // The name's row, held for share until the window commits (the last lock taken here): a retire
      // waits for this open and then sees its window, or this open waits and finds the name retired. The
      // table's guard reads the status without a lock, and a join never reaches it.
      const name = await client.query<{ status: string }>(
        'select status from pilot.behaviour_keys where organization_id = $1 and behaviour_key = $2 for share',
        [input.organizationId, input.behaviourKey],
      );
      if (name.rows[0]?.status !== 'active') throw new ValidationError(REFUSALS.pilot_behaviour_windows_active_key);
      // Its own statement after the lock, under READ COMMITTED (set above): it sees a
      // window the other open committed while this one waited. Found, the caller joins it.
      const lookUp = async (): Promise<BehaviourWindowRow | undefined> => (await client.query<BehaviourWindowRow>(
        `select ${FIELDS} from pilot.behaviour_observations_windows
          where organization_id = $1 and athlete_id = $2 and behaviour_key = $3 and closed_at is null
          order by opened_at, window_id
          limit 1`,
        [input.organizationId, input.athleteId, input.behaviourKey],
      )).rows[0];
      // Joined only where its taps can land (Overwatch 7091097843 A1): the writer checks presence on
      // the window's own run, so a window on a run the athlete has since been taken off is refused,
      // not handed back to be tapped in vain. The writer's own check, so the presence table is named
      // there alone. Presence only: the fixed context 'session' runs no drill or block check, so no
      // refusal about another coach's session plan reaches this caller (its plan was checked at its open).
      const joinable = async (found: BehaviourWindowRow): Promise<boolean> => {
        if (found.run_id === input.runId) return true;
        try {
          await reportPlaceFor(client, {
            organizationId: input.organizationId, athleteId: input.athleteId, session: { runId: found.run_id },
            context: { attemptContext: 'session' },
          });
          return true;
        } catch (error) {
          if (error instanceof ValidationError && error.message.startsWith('That athlete is not marked present')) return false;
          throw error;
        }
      };
      let found = await lookUp();
      if (found && !(await joinable(found))) {
        // One look again, never a loop (W3-WINDOWS; Overwatch 7111507024 Q3 A). A take-back closes the
        // athlete's windows on its run in its own transaction (sessionRunAthletes.ts), and this open may
        // have read the window before that committed, then waited on the mark: this new statement, under
        // READ COMMITTED, sees the close. A window still open there is old data, and is refused.
        found = await lookUp();
        if (found && !(await joinable(found))) throw new ValidationError(STALE_WINDOW);
      }
      if (found) return found;
      const inserted = await client.query<BehaviourWindowRow>(
        `insert into pilot.behaviour_observations_windows
           (organization_id, athlete_id, behaviour_key, run_id, context_kind, context_id, task_constraint, chances,
            opened_by_account_id, opened_by_role)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         returning ${FIELDS}`,
        [
          input.organizationId, input.athleteId, input.behaviourKey, input.runId, contextKind, contextId,
          input.taskConstraint, chances, input.openedByAccountId, input.openedByRole,
        ],
      );
      return inserted.rows[0];
    });
  } catch (error) {
    const pgError = error as { code?: string; constraint?: string };
    if (pgError.code === '23514' && pgError.constraint && REFUSALS[pgError.constraint]) {
      throw new ValidationError(REFUSALS[pgError.constraint]);
    }
    if (pgError.code === '23503' && pgError.constraint === 'pilot_behaviour_windows_key_fk') {
      throw new ValidationError(REFUSALS.pilot_behaviour_windows_active_key);
    }
    throw error;
  }
}

const STAFF_ROLES = ['coach', 'organization_admin', 'admin'];

/** Fail closed: an active account with an active staff membership in this gym, as the table guards require. */
async function assertStaffOfThisGym(organizationId: string, accountId: string, what: string): Promise<void> {
  const rows = await query<{ ok: number }>(
    `select 1 as ok from pilot.organization_memberships om
       join pilot.accounts acc on acc.account_id = om.account_id
      where om.account_id = $1 and om.organization_id = $2 and om.active_flag and om.role = any($3::text[])
        and acc.active_flag and acc.deleted_at is null`,
    [accountId, organizationId, STAFF_ROLES],
  );
  if (rows.length === 0) throw new ForbiddenError(`Only staff of this gym can ${what}.`);
}

/** One window of this gym (a route reads it to check the athlete before acting); refused as not in this gym otherwise. */
export async function behaviourWindowOf(organizationId: string, windowId: string): Promise<BehaviourWindowRow> {
  const rows = await query<BehaviourWindowRow>(
    `select ${FIELDS} from pilot.behaviour_observations_windows
      where organization_id = $1 and window_id::text = $2`,
    [organizationId, windowId],
  );
  if (rows.length === 0) throw new ValidationError('That window is not in this gym.');
  return rows[0];
}

/** Each chance's episode in a window, to its chance number. */
function chanceByEpisode(organizationId: string, window: BehaviourWindowRow): Map<string, number> {
  return new Map(Array.from({ length: window.chances }, (_, index) => [
    windowEpisodeId(organizationId, window.window_id, index + 1), index + 1,
  ] as const));
}

/** The open windows of one session run, for a second coach to join (Q2 A): the windows, not their taps. */
export async function listOpenBehaviourWindows(input: {
  organizationId: string;
  runId: string;
  readerAccountId: string;
}): Promise<BehaviourWindowRow[]> {
  await assertStaffOfThisGym(input.organizationId, input.readerAccountId, 'read a window');
  return query<BehaviourWindowRow>(
    `select ${FIELDS} from pilot.behaviour_observations_windows
      where organization_id = $1 and run_id = $2 and closed_at is null
      order by opened_at, window_id`,
    [input.organizationId, input.runId],
  );
}

/** An open window as the gym-wide Join list shows it: no account id, and the athlete's name to file it under. */
export type GymBehaviourWindow = Pick<BehaviourWindowRow,
  'window_id' | 'athlete_id' | 'behaviour_key' | 'context_kind' | 'context_id' | 'task_constraint' | 'chances' | 'closed_at'>
  & { athlete_name: string };

/**
 * Every open window of this gym on a session still running, whoever opened it, so a second coach can join a
 * colleague's without running a session of their own (SHADOW-JOIN-1; audit SIA-18). The windows, not their taps
 * (Q2 A: join blind). Staff of this gym only; the route drops any athlete the caller may not reach.
 */
export async function listOpenGymBehaviourWindows(input: {
  organizationId: string;
  readerAccountId: string;
}): Promise<GymBehaviourWindow[]> {
  await assertStaffOfThisGym(input.organizationId, input.readerAccountId, 'read a window');
  return query<GymBehaviourWindow>(
    `select w.window_id, w.athlete_id, a.full_name as athlete_name, w.behaviour_key, w.context_kind, w.context_id,
            w.task_constraint, w.chances, w.closed_at
       from pilot.behaviour_observations_windows w
       join pilot.athletes a on a.organization_id = w.organization_id and a.athlete_id = w.athlete_id and a.deleted_at is null
       join pilot.session_script_runs r on r.organization_id = w.organization_id and r.run_id = w.run_id and r.run_state = 'in_progress'
      where w.organization_id = $1 and w.closed_at is null
      order by a.full_name, w.athlete_id, w.opened_at, w.window_id`,
    [input.organizationId],
  );
}

/**
 * The chance the count stands at, for a coach joining or working a window: the
 * highest chance anyone has tapped, plus one (Overwatch 7084899452 point 2).
 * A number only: no polarity and no observer, so a joining coach stays blind
 * to the others' judgments (Q2 A) but codes the same attempts.
 */
export async function currentWindowChance(input: {
  organizationId: string;
  windowId: string;
  readerAccountId: string;
}): Promise<number> {
  await assertStaffOfThisGym(input.organizationId, input.readerAccountId, 'read a window');
  const window = await behaviourWindowOf(input.organizationId, input.windowId);
  const chanceOf = chanceByEpisode(input.organizationId, window);
  const tapped = await query<{ episode_id: string }>(
    `select distinct episode_id from pilot.behaviour_observations
      where organization_id = $1 and episode_id = any($2::text[])`,
    [input.organizationId, [...chanceOf.keys()]],
  );
  return Math.max(0, ...tapped.map((row) => chanceOf.get(row.episode_id) ?? 0)) + 1;
}

/** One tap: shown (occurrence) or not shown (counterexample) on one chance. */
export async function recordWindowTap(input: {
  organizationId: string;
  windowId: string;
  chance: number;
  polarity: string;
  observerAccountId: string;
  authorRole: string;
}): Promise<{ chance: number; polarity: string }> {
  if (!(POLARITIES as readonly string[]).includes(input.polarity)) {
    throw new ValidationError(`polarity must be one of: ${POLARITIES.join(', ')}.`);
  }
  const window = await behaviourWindowOf(input.organizationId, input.windowId);
  // The writer re-reads the window in its own transaction, held until the
  // report commits: open, this chance in range, this athlete, behaviour, run, drill and task.
  const written = await recordBehaviourObservation({
    organizationId: input.organizationId,
    athleteId: window.athlete_id,
    behaviourKey: window.behaviour_key,
    observerAccountId: input.observerAccountId,
    authorRole: input.authorRole,
    session: { runId: window.run_id },
    context: contextOf(window),
    windowChance: { windowId: window.window_id, chance: input.chance },
    taskConstraint: window.task_constraint,
    polarity: input.polarity,
    attributionTarget: 'unresolved',
    attributionCertainty: 'uncertain',
  });
  // Only what this coach tapped: the report's time is the chance's first tap,
  // which may be another coach's (Q2 A: join blind).
  return { chance: input.chance, polarity: written.polarity };
}

/** "Change last tap" (Q8 A): this coach's most recent tap on the window, revised to the polarity given. */
export async function changeLastWindowTap(input: {
  organizationId: string;
  windowId: string;
  polarity: string;
  observerAccountId: string;
  authorRole: string;
}): Promise<{ chance: number; polarity: string }> {
  const window = await behaviourWindowOf(input.organizationId, input.windowId);
  const chanceOf = chanceByEpisode(input.organizationId, window);
  const [last] = await query<{ episode_id: string }>(
    `select episode_id from pilot.behaviour_observations
      where organization_id = $1 and episode_id = any($2::text[]) and observer_account_id = $3
      order by created_at desc, observation_id desc
      limit 1`,
    [input.organizationId, [...chanceOf.keys()], input.observerAccountId],
  );
  const chance = last ? chanceOf.get(last.episode_id) : undefined;
  if (chance === undefined) throw new ValidationError('You have no tap on this window to change.');
  return recordWindowTap({ ...input, chance });
}

export async function closeBehaviourWindow(input: {
  organizationId: string;
  windowId: string;
  closedByAccountId: string;
}): Promise<BehaviourWindowRow> {
  await assertStaffOfThisGym(input.organizationId, input.closedByAccountId, 'close a window');
  const closed = await query<BehaviourWindowRow>(
    `update pilot.behaviour_observations_windows set closed_at = now()
      where organization_id = $1 and window_id::text = $2 and closed_at is null
      returning ${FIELDS}`,
    [input.organizationId, input.windowId],
  );
  if (closed.length > 0) return closed[0];
  await behaviourWindowOf(input.organizationId, input.windowId);
  throw new ValidationError('That window is already closed.');
}

/** This coach's own taps on a window, as they stand (revised ones replaced); no one else's (Q2 A). */
export async function listMyWindowTaps(input: {
  organizationId: string;
  windowId: string;
  observerAccountId: string;
}): Promise<{ chance: number; polarity: string }[]> {
  await assertStaffOfThisGym(input.organizationId, input.observerAccountId, 'read back window taps');
  const window = await behaviourWindowOf(input.organizationId, input.windowId);
  const chanceOf = chanceByEpisode(input.organizationId, window);
  const rows = await query<{ episode_id: string; polarity: string }>(
    `select o.episode_id, o.polarity from pilot.behaviour_observations o
      where o.organization_id = $1 and o.episode_id = any($2::text[]) and o.observer_account_id = $3
        and not exists (
          select 1 from pilot.behaviour_observations s
           where s.organization_id = o.organization_id and s.supersedes_observation_id = o.observation_id)`,
    [input.organizationId, [...chanceOf.keys()], input.observerAccountId],
  );
  return rows
    .map((row) => ({ chance: chanceOf.get(row.episode_id) ?? 0, polarity: row.polarity }))
    .filter((tap) => tap.chance > 0)
    .sort((left, right) => left.chance - right.chance);
}
