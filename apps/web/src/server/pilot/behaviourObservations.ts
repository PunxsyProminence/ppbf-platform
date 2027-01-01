import { createHash, randomBytes, randomUUID } from 'node:crypto';

import type { PoolClient } from 'pg';

import { skillCodesFromSkillFamilies } from './contentImport/referenceSets';
import { writePilotAuditEvent } from './audit';
import type { PilotRole } from './contracts';
import { query, withTransaction } from './db';
import { ConflictError, NotFoundError, ValidationError } from './errors';
import type {
  AttributionCertainty,
  AttributionTarget,
  FatigueContext,
  ObservationPolarity,
  TaskConstraint,
} from './patterns';
import type { StoredBehaviourReading } from './patterns/fromStore';
import type { ImprovementDirection } from './patterns/inference/singleCase';
import { gymDayIso } from '../../lib/gymTime';

// The learning loop's writer (lane L49): the gym's shared list of behaviour
// names (Jason 2026-10-18 Q1, "A: Shared growing list") and a coach's report of
// what an athlete did (pilot.behaviour_observations, staff only, Q2). Nothing
// here evaluates anything -- the pattern and lesson evaluators read these rows
// later -- and nothing here decides what a report means.
//
// ONE EPISODE PER ATTEMPT AND BEHAVIOUR. A report about a logged training
// attempt belongs to that attempt's episode for that behaviour (one attempt can
// show two behaviours); a report "of the same moment" as another joins its
// episode, at that moment's time; anything else starts a new one. A coach's own second report of an
// episode is a revision of their first, so one person's changed call never
// counts twice. The database holds every rule this writer relies on
// (infra/azure/pilot_slice_postgres_learning_loop_migration.sql); the checks
// here give the coach the reason instead of a 500.

export const TASK_CONSTRAINTS = ['controlled', 'constrained_live', 'live'] as const satisfies readonly TaskConstraint[];
export const FATIGUE_CONTEXTS = ['fresh', 'moderate', 'fatigued', 'unknown'] as const satisfies readonly FatigueContext[];
export const POLARITIES = ['occurrence', 'counterexample'] as const satisfies readonly ObservationPolarity[];
export const ATTRIBUTION_TARGETS = [
  'athlete', 'coach_cue', 'task_design', 'partner_role', 'environment', 'equipment', 'unresolved',
] as const satisfies readonly AttributionTarget[];
export const ATTRIBUTION_CERTAINTIES = ['stated', 'probable', 'uncertain'] as const satisfies readonly AttributionCertainty[];

/** The training-attempt context types (pilot.training_attempts.context_type), for a report with no drill. */
export const ATTEMPT_CONTEXTS = [
  'session', 'drill_assignment', 'assessment', 'film_study', 'open_floor',
  'technical_sparring', 'sparring_games', 'sparring_drills', 'open_sparring',
] as const;

/**
 * How well the coach could see it. Unsaid is 'moderate': the evaluators read
 * source quality only to drop a failed capture and to flag a low one
 * (patterns/promotion.ts), so the unmarked middle changes no count and adds
 * no warning.
 */
const VIEW_QUALITY = { clear: 'high', partial: 'low' } as const;
export type ViewQuality = keyof typeof VIEW_QUALITY;

export const BEHAVIOUR_KEY_PATTERN = /^[a-z][a-z0-9_]{2,79}$/;
/** The skill code shape (contentImport/ids.ts SKILL_CODE_PATTERN). */
export const SKILL_CODE_PATTERN = /^SK-[A-Z]+-\d{2}$/;

/** The skill codes a new behaviour name may sit under (LL-W8b): the graph's, as createBehaviourKey checks them, sorted. */
export function behaviourSkillCodes(): string[] {
  return [...skillCodesFromSkillFamilies()].filter((code) => SKILL_CODE_PATTERN.test(code)).sort();
}
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const ID_PATTERN = /^[^\s]{1,200}$/;
export const MAX_NOTE_LENGTH = 2000;
/** How far ahead of the server's clock a report's time may be (device clock skew). */
export const MAX_FUTURE_SKEW_MS = 10 * 60 * 1000;

export interface BehaviourKeyRow {
  behaviour_key: string;
  label: string;
  skill_id: string;
  status: 'active' | 'retired';
  /** Which way is better, in the lesson engine's words; null when nobody has said. */
  improvement_direction: ImprovementDirection | null;
  created_at: string;
}

const KEY_COLUMNS = 'behaviour_key, label, skill_id, status, improvement_direction, created_at';
export const IMPROVEMENT_DIRECTIONS = ['decrease', 'increase'] as const satisfies readonly ImprovementDirection[];
const DIRECTION_WORDS = { decrease: 'less often', increase: 'more often' } as const satisfies Record<ImprovementDirection, string>;

function improvementDirection(value: unknown): ImprovementDirection {
  const direction = IMPROVEMENT_DIRECTIONS.find((word) => word === value);
  if (!direction) throw new ValidationError('Say which way is better: the behaviour shows less often, or more often.');
  return direction;
}

export interface BehaviourObservationRow {
  observation_id: string;
  athlete_id: string;
  behaviour_key: string;
  behaviour_label: string;
  episode_id: string;
  session_key: string;
  task_context_key: string;
  task_constraint: TaskConstraint;
  fatigue_context: FatigueContext;
  polarity: ObservationPolarity;
  attribution_target: AttributionTarget;
  attribution_certainty: AttributionCertainty;
  source_quality: string;
  observer_account_id: string | null;
  author_role: string;
  supersedes_observation_id: string | null;
  note: string;
  observed_at: string;
  created_at: string;
}

export async function listBehaviourKeys(organizationId: string): Promise<BehaviourKeyRow[]> {
  return query<BehaviourKeyRow>(
    // Read through the row's JSON, so a database that has not had the direction migration yet still gives the
    // list, with nobody having said: the tap screen, the pattern read and the ladder save all start here.
    `select behaviour_key, label, skill_id, status, to_jsonb(k) ->> 'improvement_direction' as improvement_direction, created_at
       from pilot.behaviour_keys k
      where organization_id = $1
      order by status, label`,
    [organizationId],
  );
}

/**
 * A behaviour name's key is minted here, never typed: a coach writes the label,
 * and a key a coach typed could carry a child's name into the reports'
 * episode ids and the interventions that cite it, where the purge's name scrub
 * cannot reach (it scrubs text, not keys). The label carries every human word.
 */
function mintBehaviourKey(): string {
  return `bk_${randomBytes(8).toString('hex')}`;
}

export async function createBehaviourKey(input: {
  organizationId: string;
  label: string;
  skillId: string;
  /** Which way is better: asked of whoever adds the name, never assumed. */
  improvementDirection: unknown;
  createdByAccountId: string;
  createdByRole: PilotRole;
}): Promise<BehaviourKeyRow> {
  const label = input.label.trim();
  // Characters, as the table's length() counts them -- not UTF-16 units.
  const labelLength = Array.from(label).length;
  if (labelLength < 3 || labelLength > 120 || !/\S/.test(label)) {
    throw new ValidationError('A behaviour name is 3-120 characters.');
  }
  // A code of the right shape is not enough: it must be a skill in the graph
  // (Q1, "each name sits under one skill in the 67-skill graph").
  if (!SKILL_CODE_PATTERN.test(input.skillId) || !skillCodesFromSkillFamilies().has(input.skillId)) {
    throw new ValidationError('A behaviour name sits under one skill code from the skill graph, such as SK-JAB-01.');
  }
  const direction = improvementDirection(input.improvementDirection);
  try {
    // ONE NAME, ONE KEY. The list is shared (Q1): a second coach typing the
    // same name under the same skill -- or a retried save -- gets the name
    // already there, so their reports meet on one key instead of splitting
    // into two patterns. Same name = same skill and the same words, ignoring
    // case and outer spaces. Serialised per name, so two saves at once cannot
    // both miss the other. (No unique index: the purge's name scrub could
    // make two different labels identical, and must never fail on that.)
    return await withTransaction(async (client) => {
      await client.query(
        `select pg_advisory_xact_lock(hashtextextended('pilot.behaviour_keys|' || $1 || '|' || $2 || '|' || lower($3), 0))`,
        [input.organizationId, input.skillId, label],
      );
      // The purge can leave two names alike: one that already agrees comes first, then one that disagrees, so a
      // name is never told one thing beside its twin that says the other.
      const existing = await client.query<BehaviourKeyRow>(
        `select ${KEY_COLUMNS} from pilot.behaviour_keys
          where organization_id = $1 and skill_id = $2 and status = 'active' and lower(btrim(label)) = lower($3)
          order by case when improvement_direction = $4 then 0 when improvement_direction is null then 2 else 1 end, created_at
          limit 1
          for no key update`,
        [input.organizationId, input.skillId, label, direction],
      );
      const found = existing.rows[0];
      if (found) {
        // The other way round is a disagreement, not a save: nothing changes here, and changing it is its own act.
        if (found.improvement_direction && found.improvement_direction !== direction) {
          throw new ConflictError(`That name is already on the list as better when it shows ${DIRECTION_WORDS[found.improvement_direction]}. Pick it in the list to change that.`);
        }
        return writeDirection(client, found, { ...input, direction, accountId: input.createdByAccountId, role: input.createdByRole });
      }
      const rows = await client.query<BehaviourKeyRow>(
        `insert into pilot.behaviour_keys (organization_id, behaviour_key, label, skill_id, improvement_direction, created_by_account_id)
         values ($1, $2, $3, $4, $5, $6)
         returning ${KEY_COLUMNS}`,
        [input.organizationId, mintBehaviourKey(), label, input.skillId, direction, input.createdByAccountId],
      );
      return rows.rows[0];
    });
  } catch (error) {
    // 64 random bits: a collision is not a coach's mistake, so it is not dressed as one.
    if ((error as { code?: string }).code === '23505') {
      throw new ValidationError('That behaviour name could not be saved. Try again.');
    }
    throw refusalFrom(error);
  }
}

/**
 * Writes a name's direction, with who changed it and from what, on one
 * transaction. The caller holds the row's lock (no key update: a report or ladder
 * save that only refers to the name does not wait). The same value writes nothing.
 * The label stays out of the audit row: a coach may have typed a child's name
 * into it, and the purge does not scrub it there.
 */
async function writeDirection(
  client: PoolClient,
  row: BehaviourKeyRow,
  change: { organizationId: string; direction: ImprovementDirection; accountId: string; role: PilotRole },
): Promise<BehaviourKeyRow> {
  if (row.improvement_direction === change.direction) return row;
  const updated = await client.query<BehaviourKeyRow>(
    `update pilot.behaviour_keys set improvement_direction = $3
      where organization_id = $1 and behaviour_key = $2
      returning ${KEY_COLUMNS}`,
    [change.organizationId, row.behaviour_key, change.direction],
  );
  await writePilotAuditEvent({
    event_type: 'update',
    actor_account_id: change.accountId,
    actor_role: change.role,
    organization_id: change.organizationId,
    entity_type: 'behaviour_key',
    entity_id: row.behaviour_key,
    details: { improvement_direction: { from: row.improvement_direction, to: change.direction } },
  }, client);
  return updated.rows[0];
}

/**
 * Says, or corrects, which way is better for a name already on the gym's list.
 * It is never cleared. `from` is what the caller was shown: if someone has said
 * otherwise since, nothing is changed and the caller is told (409).
 */
export async function setBehaviourKeyDirection(input: {
  organizationId: string;
  behaviourKey: string;
  from: unknown;
  improvementDirection: unknown;
  accountId: string;
  role: PilotRole;
}): Promise<BehaviourKeyRow> {
  const direction = improvementDirection(input.improvementDirection);
  // Not a key's shape (a NUL would be a database error): no such name.
  if (!BEHAVIOUR_KEY_PATTERN.test(input.behaviourKey)) throw new NotFoundError('That behaviour name is not on this gym\'s list.');
  if (input.from !== null && !IMPROVEMENT_DIRECTIONS.some((word) => word === input.from)) {
    throw new ValidationError('Say what the screen showed before: a direction, or null for none.');
  }
  return withTransaction(async (client) => {
    const found = await client.query<BehaviourKeyRow>(
      `select ${KEY_COLUMNS} from pilot.behaviour_keys where organization_id = $1 and behaviour_key = $2 for no key update`,
      [input.organizationId, input.behaviourKey],
    );
    if (!found.rows[0]) throw new NotFoundError('That behaviour name is not on this gym\'s list.');
    // A retired name takes no new reports; a screen still holding it is told, and nothing changes.
    if (found.rows[0].status === 'retired') throw new ConflictError('That behaviour name is retired.');
    const stored = found.rows[0].improvement_direction;
    // Already the answer asked for: a retried save, or two staff agreeing. Any other difference is news to the caller.
    if (stored && stored !== direction && stored !== input.from) {
      throw new ConflictError(`Not changed: someone has since said it is better when it shows ${DIRECTION_WORDS[stored]}.`);
    }
    return writeDirection(client, found.rows[0], { ...input, direction });
  });
}

/**
 * Takes a name off the list new reports are filed under: active to retired, and nothing else moves
 * (SIA-01). Reports already filed keep its key, and nothing brings it back. Refused while a window on
 * a running session, or a pose draft, is open on it, since every tap in it would then be refused. A name
 * already retired is answered as it stands, so a retried save is safe. The label stays out of the
 * audit row, as with the direction above.
 */
export async function retireBehaviourKey(input: {
  organizationId: string;
  behaviourKey: string;
  accountId: string;
  role: PilotRole;
}): Promise<BehaviourKeyRow> {
  if (!BEHAVIOUR_KEY_PATTERN.test(input.behaviourKey)) throw new NotFoundError('That behaviour name is not on this gym\'s list.');
  return withTransaction(async (client) => {
    // READ COMMITTED, set and not assumed: the window check below must see one committed while the lock waited.
    await client.query('set transaction isolation level read committed');
    // The name's row first. A window being opened holds it for share (openBehaviourWindow), so this
    // waits and then sees that window; a report only refers to the key and does not wait.
    const found = await client.query<BehaviourKeyRow>(
      `select ${KEY_COLUMNS} from pilot.behaviour_keys where organization_id = $1 and behaviour_key = $2 for no key update`,
      [input.organizationId, input.behaviourKey],
    );
    if (!found.rows[0]) throw new NotFoundError('That behaviour name is not on this gym\'s list.');
    if (found.rows[0].status === 'retired') return found.rows[0];
    const table = await client.query<{ present: boolean }>(
      `select to_regclass('pilot.behaviour_observations_windows') is not null as present`,
    );
    if (table.rows[0]?.present) {
      const open = await client.query(
        `select 1 from pilot.behaviour_observations_windows w
           join pilot.session_script_runs r on r.organization_id = w.organization_id and r.run_id = w.run_id
          where w.organization_id = $1 and w.behaviour_key = $2 and w.closed_at is null and r.run_state = 'in_progress'
          limit 1`,
        [input.organizationId, input.behaviourKey],
      );
      if (open.rows.length > 0) {
        throw new ConflictError('A window is open on this behaviour. Close it, or wait for its session to end.');
      }
    }
    // A draft being made holds the name for share too (behaviourDrafts.ts). A purged athlete's takes no taps.
    const drafts = await client.query<{ present: boolean }>(
      `select to_regclass('pilot.behaviour_observations_drafts') is not null as present`,
    );
    if (drafts.rows[0]?.present) {
      const open = await client.query(
        `select 1 from pilot.behaviour_observations_drafts
          where organization_id = $1 and behaviour_key = $2 and closed_at is null and withdrawn_at is null and deidentified_at is null
          limit 1`,
        [input.organizationId, input.behaviourKey],
      );
      if (open.rows.length > 0) throw new ConflictError('A draft is open on this behaviour. Close or withdraw it first.');
    }
    const updated = await client.query<BehaviourKeyRow>(
      `update pilot.behaviour_keys set status = 'retired'
        where organization_id = $1 and behaviour_key = $2
        returning ${KEY_COLUMNS}`,
      [input.organizationId, input.behaviourKey],
    );
    await writePilotAuditEvent({
      event_type: 'update',
      actor_account_id: input.accountId,
      actor_role: input.role,
      organization_id: input.organizationId,
      entity_type: 'behaviour_key',
      entity_id: input.behaviourKey,
      details: { status: { from: 'active', to: 'retired' } },
    }, client);
    return updated.rows[0];
  });
}

export type SessionRef = { runId: string } | { date: string };
export type ContextRef = { drillId: string } | { blockId: string } | { attemptContext: string };

export interface RecordBehaviourObservationInput {
  organizationId: string;
  athleteId: string;
  behaviourKey: string;
  observerAccountId: string;
  authorRole: string;
  session: SessionRef;
  context: ContextRef;
  /** The logged training attempt this report is about: its episode. */
  trainingAttemptId?: string;
  /** Another report of the same moment: this report joins its episode. */
  sameMomentAs?: string;
  /**
   * A tap in a sampled window (behaviourSampleWindows.ts): the episode is fixed
   * by window and chance. Checked here, in this report's transaction: the
   * window must be this gym's, open, and about this athlete, behaviour, run,
   * drill and task, and the report a bare tap (no cause, note, time or more).
   */
  windowChance?: { windowId: string; chance: number };
  /** A draft tap is its own input, RecordDraftTapInput. */
  draftChance?: never;
  taskConstraint: string;
  fatigueContext?: string;
  polarity: string;
  attributionTarget: string;
  attributionCertainty: string;
  viewQuality?: string;
  note?: string;
  observedAt?: string;
}

/**
 * The tap-time check a draft tap's caller must hand over (App Overwatch 8128272936, Q2 A): consent, the video and
 * the coach's access to the athlete. It runs in the tap's own transaction, before the writer takes any lock, so it
 * sets the lock order; it throws to refuse.
 */
export type DraftTapCheck = (
  client: PoolClient,
  tap: { organizationId: string; draftId: string; observerAccountId: string },
) => Promise<void>;

/**
 * A tap on one chance of a pose draft (docs/current/SHADOW_POSE_LINK_DESIGN.md 5.4). The athlete, behaviour,
 * context, task, day and time all come from the draft and its video, so naming one is a type error.
 */
type DraftTapField = 'organizationId' | 'observerAccountId' | 'authorRole' | 'polarity';
export type RecordDraftTapInput = Pick<RecordBehaviourObservationInput, DraftTapField>
  & { [Field in Exclude<keyof RecordBehaviourObservationInput, DraftTapField | 'draftChance'>]?: never }
  & { draftChance: { draftId: string; chance: number; check: DraftTapCheck } };
const DRAFT_TAP_FIELDS = new Set(['organizationId', 'observerAccountId', 'authorRole', 'polarity', 'draftChance']);
const DRAFT_CHANCE_FIELDS = new Set(['draftId', 'chance', 'check']);
const DRAFT_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

const REFUSALS: Record<string, string> = {
  pilot_behaviour_observations_live_athlete: 'That athlete is not on this gym\'s roster.',
  pilot_behaviour_observations_observer_of_this_gym: 'Only staff of this gym can file a behaviour report.',
  pilot_behaviour_observations_active_key: 'That behaviour name is not on the active list.',
  pilot_behaviour_observations_one_episode:
    'A report of the same moment must be about the same athlete, behaviour, session and drill.',
  pilot_behaviour_observations_own_revision: 'A report can only revise your own earlier report of the same moment.',
  pilot_behaviour_observations_draft_not_maker: 'You made this draft, so you cannot tap it: your reading would not be blind.',
  pilot_behaviour_keys_creator_of_this_gym: 'Only staff of this gym can add a behaviour name.',
};

/** A database refusal this writer can name, as the coach-readable reason; anything else unchanged. */
function refusalFrom(error: unknown): unknown {
  const pgError = error as { code?: string; constraint?: string };
  if (pgError.code === '23514' && pgError.constraint && REFUSALS[pgError.constraint]) {
    return new ValidationError(REFUSALS[pgError.constraint]);
  }
  // Two revisions of one report at once: the second finds it already revised.
  if (pgError.code === '23505' && pgError.constraint === 'idx_behaviour_observations_one_successor') {
    return new ValidationError('That report was just revised. Reload and try again.');
  }
  return error;
}

function oneOf<T extends string>(value: string | undefined, allowed: readonly T[], field: string): T {
  if (value === undefined || !(allowed as readonly string[]).includes(value)) {
    throw new ValidationError(`${field} must be one of: ${allowed.join(', ')}.`);
  }
  return value as T;
}

function plainId(value: string, field: string): string {
  if (!ID_PATTERN.test(value)) throw new ValidationError(`${field} is invalid.`);
  return value;
}

async function exists(client: PoolClient, sql: string, params: unknown[]): Promise<boolean> {
  return (await client.query(sql, params)).rows.length > 0;
}

/**
 * The session a report is filed under: its key, and for a run, the script the
 * run delivered (null for a run with no script). A day has no record behind it
 * -- no run, no plan, no attendance -- so a report against a day is checked
 * for its shape only; the checks against what happened need a run.
 *
 * WHO WAS THERE (Jason 2026-10-18, "A: Strict (Rec.)"). A report under a run
 * is about an athlete a coach marked present on that run
 * (pilot.session_run_athletes, mark not taken back): a report of a child who
 * was not there is not evidence of what they did there.
 *
 * WHILE THE CLASS RUNS (SWEEP-RACE-1; Overwatch 8093955153 Q1 A). forWrite is
 * the report writer's: the run is held (for share) until the report commits,
 * and an ended run is refused. A settle, the coach's or the idle sweep's,
 * waits for this report and then sees it, or this report waits for the settle.
 * LOCK ORDER: the run, the mark, the window, the episode. A caller that only
 * asks (reportPlaceFor) does not hold the run: opening a window asks about a
 * second run, and two runs held in no fixed order could deadlock.
 */
async function sessionFor(
  client: PoolClient,
  organizationId: string,
  session: SessionRef,
  athleteId: string,
  { forWrite }: { forWrite: boolean },
): Promise<{ sessionKey: string; run: { scriptId: string | null } | null }> {
  if ('runId' in session) {
    const runId = plainId(session.runId, 'session run');
    // Held from here in a write: nothing before the commit may call a reader that sweeps idle runs
    // (sessionScriptRuns.ts closeIdleSessionRuns), which waits for this row on its own connection.
    const run = await client.query<{ script_id: string | null; run_state: string | null }>(
      `select script_id, run_state from pilot.session_script_runs
        where organization_id = $1 and run_id = $2${forWrite ? ' for share' : ''}`,
      [organizationId, runId],
    );
    if (run.rows.length === 0) throw new ValidationError('That session run is not in this gym.');
    if (forWrite && run.rows[0].run_state !== 'in_progress') throw new ValidationError('That session run has ended.');
    // The mark is held (for share) until this report commits: a mark taken
    // back at the same moment waits, so it cannot pass a report for a child
    // it has just recorded as not there.
    const present = await exists(
      client,
      `select 1 from pilot.session_run_athletes
        where organization_id = $1 and run_id = $2 and athlete_id = $3 and removed_at is null
        for share`,
      [organizationId, runId, athleteId],
    );
    if (!present) throw new ValidationError('That athlete is not marked present in that session run. Presence is marked on the live run screen.');
    return { sessionKey: `run:${runId}`, run: { scriptId: run.rows[0].script_id } };
  }
  // Round-tripped, so 2026-02-31 (which Date.parse rolls into March) is refused.
  const parsed = new Date(`${session.date}T00:00:00Z`);
  if (!DATE_PATTERN.test(session.date) || Number.isNaN(parsed.getTime())
      || parsed.toISOString().slice(0, 10) !== session.date) {
    throw new ValidationError('A session day is a date, YYYY-MM-DD.');
  }
  return { sessionKey: `day:${session.date}`, run: null };
}

async function contextKeyFor(
  client: PoolClient,
  organizationId: string,
  context: ContextRef,
  run: { scriptId: string | null } | null,
): Promise<string> {
  // WHAT THE RUN DELIVERED. A report filed under a run that delivered a script
  // names a block of that script, or a drill one of its blocks runs (by
  // lineage, so a re-versioned drill still counts): a drill or block that was
  // not in that session is not evidence of what the athlete did there. A run
  // with no script has no plan on record to check against, and neither does a
  // day, so there it is the gym check alone.
  const scriptId = run?.scriptId ?? null;
  // A drill is keyed by its LINEAGE, not its version: a drill re-versioned, or
  // reached through a session block that runs it, is still one context, or
  // "seen in more than one drill" would count edits.
  if ('drillId' in context) {
    const drillId = plainId(context.drillId, 'drill');
    const drill = await client.query<{ lineage_id: string }>(
      'select lineage_id from pilot.drill_library where organization_id = $1 and drill_id = $2',
      [organizationId, drillId],
    );
    if (drill.rows.length === 0) throw new ValidationError('That drill is not in this gym\'s library.');
    if (scriptId !== null && !(await exists(
      client,
      `select 1 from pilot.session_script_blocks b
         join pilot.drill_library d on d.organization_id = b.organization_id and d.drill_id = b.drill_id
        where b.organization_id = $1 and b.script_id = $2 and d.lineage_id = $3`,
      [organizationId, scriptId, drill.rows[0].lineage_id],
    ))) {
      throw new ValidationError('That drill was not part of that session run.');
    }
    return `drill:${drill.rows[0].lineage_id}`;
  }
  if ('blockId' in context) {
    const blockId = plainId(context.blockId, 'session block');
    const block = await client.query<{ lineage_id: string | null; script_id: string }>(
      `select d.lineage_id, b.script_id from pilot.session_script_blocks b
         left join pilot.drill_library d on d.organization_id = b.organization_id and d.drill_id = b.drill_id
        where b.organization_id = $1 and b.block_id = $2`,
      [organizationId, blockId],
    );
    if (block.rows.length === 0) throw new ValidationError('That session block is not in this gym.');
    if (scriptId !== null && block.rows[0].script_id !== scriptId) {
      throw new ValidationError('That session block was not part of that session run.');
    }
    return block.rows[0].lineage_id ? `drill:${block.rows[0].lineage_id}` : `block:${blockId}`;
  }
  return `context:${oneOf(context.attemptContext, ATTEMPT_CONTEXTS, 'context')}`;
}

/** RFC 4122 version 5: a name-based UUID (SHA-1), hand-built on node:crypto. */
export function uuidV5(name: string, namespace: string): string {
  const bytes = createHash('sha1')
    .update(Buffer.concat([Buffer.from(namespace.replace(/-/g, ''), 'hex'), Buffer.from(name, 'utf8')]))
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** PATTERN-1d's namespace for window chances: a fixed random UUID, never reused. */
const WINDOW_EPISODE_NAMESPACE = '5d0c3a2e-8b7f-4c1e-9a64-2f8e1b7d4c90';
/** Draft chances' own namespace: a fixed random UUID, never reused. */
const DRAFT_EPISODE_NAMESPACE = 'a0869aad-3e28-4ec1-95ea-f526ca4358ea';
/** A window's or a draft's chance: version 5, where every other `ep:` id is a random version 4. */
const CHANCE_EPISODE = /^ep:[0-9a-f]{8}-[0-9a-f]{4}-5/;

/** The episode's own lock, which the table's guard also takes. */
async function lockEpisode(client: PoolClient, organizationId: string, episodeId: string): Promise<void> {
  await client.query(
    `select pg_advisory_xact_lock(hashtextextended('pilot.behaviour_observations|' || $1 || '|' || $2, 0))`,
    [organizationId, episodeId],
  );
}

/**
 * The episode of one chance in one sampled window (Q2 A): every coach who taps
 * that chance writes to it, so their readings are paired judgments, and no
 * other report can land on it by accident.
 */
export function windowEpisodeId(organizationId: string, windowId: string, chance: number): string {
  return `ep:${uuidV5(`${organizationId}|${windowId}|${chance}`, WINDOW_EPISODE_NAMESPACE)}`;
}

/** The episode of one chance in one pose draft: every coach who taps it writes here, so their readings pair up. */
export function draftEpisodeId(organizationId: string, draftId: string, chance: number): string {
  return `ep:${uuidV5(`${organizationId}|${draftId}|${chance}`, DRAFT_EPISODE_NAMESPACE)}`;
}

/** Where a report would be filed (behaviourSampleWindows.ts opens a window here): refused with the reason. */
export async function reportPlaceFor(
  client: PoolClient,
  input: { organizationId: string; athleteId: string; session: SessionRef; context: ContextRef },
): Promise<{ sessionKey: string; taskContextKey: string }> {
  const { sessionKey, run } = await sessionFor(client, input.organizationId, input.session, input.athleteId, { forWrite: false });
  return { sessionKey, taskContextKey: await contextKeyFor(client, input.organizationId, input.context, run) };
}

/** The episode, and the time its moment happened when that is already on record. */
async function episodeFor(
  client: PoolClient,
  input: RecordBehaviourObservationInput,
): Promise<{ episodeId: string; momentAt: string | null }> {
  if (input.trainingAttemptId && input.sameMomentAs) {
    throw new ValidationError('Name the training attempt or the report of the same moment, not both.');
  }
  if (input.windowChance && (input.trainingAttemptId || input.sameMomentAs)) {
    throw new ValidationError('A window tap names its window chance and no other moment.');
  }
  if (input.windowChance) {
    const { windowId, chance } = input.windowChance;
    // Held for share until this report commits: closing the window waits.
    const window = await client.query<{
      chances: number; closed_at: string | null; athlete_id: string; behaviour_key: string; run_id: string;
      context_kind: string; context_id: string; task_constraint: string;
    }>(
      `select chances, closed_at, athlete_id, behaviour_key, run_id, context_kind, context_id, task_constraint
         from pilot.behaviour_observations_windows
        where organization_id = $1 and window_id::text = $2
        for share`,
      [input.organizationId, plainId(windowId, 'window')],
    );
    const found = window.rows[0];
    if (!found) throw new ValidationError('That window is not in this gym.');
    const [contextKind, contextId] = 'drillId' in input.context ? ['drill', input.context.drillId]
      : 'blockId' in input.context ? ['block', input.context.blockId] : ['context', input.context.attemptContext];
    if (found.athlete_id !== input.athleteId || found.behaviour_key !== input.behaviourKey
        || !('runId' in input.session) || found.run_id !== input.session.runId
        || found.context_kind !== contextKind || found.context_id !== contextId || found.task_constraint !== input.taskConstraint) {
      throw new ValidationError('That window is about another athlete, behaviour, session, drill or task.');
    }
    // A tap says shown or not shown, and nothing else (Q3 A: no cause).
    if (input.attributionTarget !== 'unresolved' || input.attributionCertainty !== 'uncertain'
        || (input.note ?? '').trim() !== '' || input.observedAt !== undefined
        || input.fatigueContext !== undefined || input.viewQuality !== undefined) {
      throw new ValidationError('A window tap is shown or not shown, with no cause, note, time, fatigue or view.');
    }
    if (found.closed_at !== null) throw new ValidationError('That window is closed.');
    if (!Number.isInteger(chance) || chance < 1 || chance > found.chances) {
      throw new ValidationError(`A chance in this window is 1 to ${found.chances}.`);
    }
    const episodeId = windowEpisodeId(input.organizationId, windowId, chance);
    // Every reading of a chance is of one moment: the first tap's. The
    // episode's lock first (the writer takes it again; it is the same lock), so
    // two first taps at once cannot each find none and keep their own time.
    await lockEpisode(client, input.organizationId, episodeId);
    const first = await client.query<{ observed_at: string | null }>(
      `select min(observed_at) as observed_at from pilot.behaviour_observations
        where organization_id = $1 and episode_id = $2`,
      [input.organizationId, episodeId],
    );
    const firstAt = first.rows[0]?.observed_at ?? null;
    return { episodeId, momentAt: firstAt === null ? null : new Date(firstAt).toISOString() };
  }
  if (input.trainingAttemptId) {
    const attemptId = plainId(input.trainingAttemptId, 'training attempt');
    // The attempt must be THIS athlete's: an episode names one athlete.
    const attempt = await client.query<{ attempted_at: string }>(
      `select attempted_at from pilot.training_attempts
        where organization_id = $1 and attempt_id = $2 and athlete_id = $3`,
      [input.organizationId, attemptId, input.athleteId],
    );
    if (attempt.rows.length === 0) throw new ValidationError('That training attempt is not this athlete\'s.');
    return {
      episodeId: `attempt:${attemptId}:${input.behaviourKey}`,
      momentAt: new Date(attempt.rows[0].attempted_at).toISOString(),
    };
  }
  if (input.sameMomentAs) {
    const earlier = await client.query<{ episode_id: string; observed_at: string }>(
      `select episode_id, observed_at from pilot.behaviour_observations
        where organization_id = $1 and observation_id::text = $2 and athlete_id = $3`,
      [input.organizationId, plainId(input.sameMomentAs, 'report'), input.athleteId],
    );
    if (earlier.rows.length === 0) throw new ValidationError('That report is not this athlete\'s.');
    // A window's or a draft's chances take taps only, through their own checks.
    if (CHANCE_EPISODE.test(earlier.rows[0].episode_id)) {
      throw new ValidationError('That report is a tap in a sampled window or a draft; tap it there instead.');
    }
    return {
      episodeId: earlier.rows[0].episode_id,
      momentAt: new Date(earlier.rows[0].observed_at).toISOString(),
    };
  }
  return { episodeId: `ep:${randomUUID()}`, momentAt: null };
}

/**
 * An ISO 8601 time WITH its offset (Z or +hh:mm), normalised; refused with the
 * reason otherwise. No offset would be read in the server's own zone, and a
 * date that rolls over (2026-02-31) is not a date.
 */
function isoTime(value: string): string {
  const shape = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  const parsed = new Date(value);
  const day = shape?.[1];
  const sameDay = day !== undefined && !Number.isNaN(new Date(`${day}T00:00:00Z`).getTime())
    && new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) === day;
  if (!shape || Number.isNaN(parsed.getTime()) || !sameDay) {
    throw new ValidationError('observedAt is an ISO 8601 time with its offset, such as 2026-10-18T17:30:00Z.');
  }
  // A mistyped future year would stretch the evidence's span and keep it
  // "recent" for as long as the typo lasts.
  if (parsed.getTime() > Date.now() + MAX_FUTURE_SKEW_MS) {
    throw new ValidationError('observedAt is in the future.');
  }
  return parsed.toISOString();
}

export async function recordBehaviourObservation(
  input: RecordBehaviourObservationInput | RecordDraftTapInput,
): Promise<BehaviourObservationRow> {
  if (input.draftChance !== undefined) return recordDraftTap(input);
  const taskConstraint = oneOf(input.taskConstraint, TASK_CONSTRAINTS, 'taskConstraint');
  const fatigueContext = oneOf(input.fatigueContext ?? 'unknown', FATIGUE_CONTEXTS, 'fatigueContext');
  const polarity = oneOf(input.polarity, POLARITIES, 'polarity');
  const attributionTarget = oneOf(input.attributionTarget, ATTRIBUTION_TARGETS, 'attributionTarget');
  const attributionCertainty = oneOf(input.attributionCertainty, ATTRIBUTION_CERTAINTIES, 'attributionCertainty');
  const sourceQuality = input.viewQuality === undefined
    ? 'moderate'
    : VIEW_QUALITY[oneOf(input.viewQuality, Object.keys(VIEW_QUALITY) as ViewQuality[], 'viewQuality')];
  const note = (input.note ?? '').trim();
  if (note.length > MAX_NOTE_LENGTH) throw new ValidationError(`A note is at most ${MAX_NOTE_LENGTH} characters.`);
  const givenAt = input.observedAt === undefined ? null : isoTime(input.observedAt);

  try {
    return await withTransaction(async (client) => {
      // READ COMMITTED, set and not assumed: a report that waited on the run's lock reads it as it now stands.
      await client.query('set transaction isolation level read committed');
      const { sessionKey, run } = await sessionFor(client, input.organizationId, input.session, input.athleteId, { forWrite: true });
      const taskContextKey = await contextKeyFor(client, input.organizationId, input.context, run);
      const { episodeId, momentAt } = await episodeFor(client, input);
      // A report of a moment already on record keeps that moment's time, so a
      // revision written later is not read as a later event; a time sent with
      // it does not move the moment.
      const observedAt = momentAt ?? givenAt ?? new Date().toISOString();
      return fileReport(client, {
        ...input, taskConstraint, fatigueContext, polarity, attributionTarget, attributionCertainty, sourceQuality,
        note, episodeId, sessionKey, taskContextKey, observedAt, draft: null,
      });
    });
  } catch (error) {
    throw refusalFrom(error);
  }
}

interface FiledReport {
  organizationId: string; athleteId: string; behaviourKey: string; episodeId: string; sessionKey: string; taskContextKey: string;
  taskConstraint: string; fatigueContext: string; polarity: string; attributionTarget: string; attributionCertainty: string;
  sourceQuality: string; observerAccountId: string; authorRole: string; note: string; observedAt: string;
  /** Null for a report made without a draft, whose insert then names neither draft column: a database without them still files it. */
  draft: { id: string; chance: number } | null;
}

async function fileReport(client: PoolClient, report: FiledReport): Promise<BehaviourObservationRow> {
  // The episode's own lock (the table's guard takes the same one), before
  // looking for this observer's earlier report: a double-tap cannot find
  // "none" twice and count one coach's call twice.
  await lockEpisode(client, report.organizationId, report.episodeId);
  // This observer's own latest report of the episode, if any: the new
  // report revises it rather than counting a second time.
  const own = await client.query<{ observation_id: string }>(
    `select o.observation_id from pilot.behaviour_observations o
      where o.organization_id = $1 and o.episode_id = $2 and o.observer_account_id = $3
        and not exists (
          select 1 from pilot.behaviour_observations s
           where s.organization_id = o.organization_id and s.supersedes_observation_id = o.observation_id)
      order by o.created_at desc, o.observation_id desc
      limit 1`,
    [report.organizationId, report.episodeId, report.observerAccountId],
  );
  const inserted = await client.query<{ observation_id: string }>(
    `insert into pilot.behaviour_observations
       (organization_id, athlete_id, behaviour_key, episode_id, session_key, task_context_key,
        task_constraint, fatigue_context, polarity, attribution_target, attribution_certainty,
        source_type, source_quality, interpretation, observer_account_id, author_role,
        supersedes_observation_id, note, observed_at${report.draft ? ', draft_id, draft_chance' : ''})
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'coach_tag', $12, 'human_observed',
             $13, $14, $15, $16, $17${report.draft ? ', $18, $19' : ''})
     returning observation_id`,
    [
      report.organizationId, report.athleteId, report.behaviourKey, report.episodeId, report.sessionKey, report.taskContextKey,
      report.taskConstraint, report.fatigueContext, report.polarity, report.attributionTarget, report.attributionCertainty,
      report.sourceQuality, report.observerAccountId, report.authorRole, own.rows[0]?.observation_id ?? null, report.note,
      report.observedAt, ...(report.draft ? [report.draft.id, report.draft.chance] : []),
    ],
  );
  const rows = await client.query<BehaviourObservationRow>(
    `${OBSERVATION_SELECT} where o.organization_id = $1 and o.observation_id = $2`,
    [report.organizationId, inserted.rows[0].observation_id],
  );
  return rows.rows[0];
}

/**
 * A coach's own report of one chance in an open pose draft: shown or not shown, and nothing else. The model's reading is
 * never read or returned here. A closed draft takes no correction (design section 4, step 4).
 */
async function recordDraftTap(input: RecordDraftTapInput): Promise<BehaviourObservationRow> {
  const polarity = oneOf(input.polarity, POLARITIES, 'polarity');
  // At run time too, not only in the type: an athlete, a note or a time sent along is refused, never dropped in silence.
  const unknown = (fields: object, known: Set<string>) => Object.entries(fields).some(([field, value]) => value !== undefined && !known.has(field));
  if (unknown(input, DRAFT_TAP_FIELDS) || unknown(input.draftChance, DRAFT_CHANCE_FIELDS)) {
    throw new ValidationError('A draft tap is shown or not shown, with nothing else.');
  }
  const { organizationId, observerAccountId, authorRole } = input;
  const { draftId, chance, check } = input.draftChance;
  // A caller's mistake, not a coach's.
  if (typeof check !== 'function') throw new Error('A draft tap needs its tap-time check.');
  if (typeof draftId !== 'string' || !DRAFT_ID.test(draftId)) throw new ValidationError('draft is invalid.');
  if (!Number.isInteger(chance)) throw new ValidationError('That chance is not in this draft.');
  try {
    return await withTransaction(async (client) => {
      // READ COMMITTED, set and not assumed: a tap that waited on a close reads the draft as it now stands.
      await client.query('set transaction isolation level read committed');
      await check(client, { organizationId, draftId, observerAccountId });
      // Held for share until this tap commits: a close, stop or withdrawal waits.
      const drafts = await client.query<{
        id: string; athlete_id: string; behaviour_key: string; task_context_key: string; task_constraint: string;
        filmed_on: string; video_session_id: string | null; closed: boolean; stopped: boolean; withdrawn: boolean;
      }>(
        `select draft_id::text as id, athlete_id, behaviour_key, task_context_key, task_constraint,
                to_char(filmed_on, 'YYYY-MM-DD') as filmed_on, video_session_id,
                closed_at is not null as closed, stopped_at is not null as stopped, withdrawn_at is not null as withdrawn
           from pilot.behaviour_observations_drafts
          where organization_id = $1 and draft_id::text = $2
          for share`,
        [organizationId, draftId],
      );
      const draft = drafts.rows[0];
      if (!draft) throw new ValidationError('That draft is not in this gym.');
      if (draft.withdrawn) throw new ValidationError('That draft was withdrawn.');
      if (draft.closed) throw new ValidationError('That draft is closed.');
      if (draft.stopped) throw new ValidationError('That draft has stopped, so it takes no more taps.');
      // Compared as text, so a number too large for the column is no database error.
      const chances = await client.query<{ chance: number; middle_ms: number }>(
        `select chance, middle_ms from pilot.behaviour_observations_draft_chances
          where organization_id = $1 and draft_id = $2 and chance::text = $3`,
        [organizationId, draft.id, String(chance)],
      );
      const found = chances.rows[0];
      if (!found) throw new ValidationError('That chance is not in this draft.');
      const videos = await client.query<{ recorded_at: Date | null }>(
        'select recorded_at from pilot.video_sessions where organization_id = $1 and video_session_id = $2',
        [organizationId, draft.video_session_id],
      );
      if (!videos.rows[0]) throw new ValidationError('That draft\'s video is gone.');
      const recordedAt = videos.rows[0].recorded_at;
      if (recordedAt === null) throw new ValidationError('That draft\'s video has no recording time, so a tap cannot be dated.');
      if (gymDayIso(recordedAt) !== draft.filmed_on) {
        throw new ValidationError('That draft\'s filming day is not the day its video was recorded.');
      }
      const moment = recordedAt.getTime() + found.middle_ms;
      // As isoTime refuses it: an upload's recording time is not checked against the clock.
      if (moment > Date.now() + MAX_FUTURE_SKEW_MS) throw new ValidationError('That draft\'s video has a recording time in the future.');
      return fileReport(client, {
        organizationId, athleteId: draft.athlete_id, behaviourKey: draft.behaviour_key,
        episodeId: draftEpisodeId(organizationId, draft.id, found.chance), sessionKey: `day:${draft.filmed_on}`,
        taskContextKey: draft.task_context_key, taskConstraint: draft.task_constraint, fatigueContext: 'unknown', polarity,
        attributionTarget: 'unresolved', attributionCertainty: 'uncertain', sourceQuality: 'moderate',
        observerAccountId, authorRole, note: '', observedAt: new Date(moment).toISOString(),
        draft: { id: draft.id, chance: found.chance },
      });
    });
  } catch (error) {
    throw refusalFrom(error);
  }
}

const OBSERVATION_SELECT = `select o.observation_id, o.athlete_id, o.behaviour_key, k.label as behaviour_label,
       o.episode_id, o.session_key, o.task_context_key, o.task_constraint, o.fatigue_context, o.polarity,
       o.attribution_target, o.attribution_certainty, o.source_quality, o.observer_account_id, o.author_role,
       o.supersedes_observation_id, o.note, o.observed_at, o.created_at
  from pilot.behaviour_observations o
  join pilot.behaviour_keys k on k.organization_id = o.organization_id and k.behaviour_key = o.behaviour_key`;

/**
 * The episodes of the sampled windows still open, of one athlete or of one
 * behaviour (PATTERN-1e): their taps stay out of the reports list and the tier
 * engine until the window closes, so a coach who joins a window is blind to the
 * others' judgments (Q2 A; Overwatch 7084899452 point 1, 7085598624 point 2).
 * None where the window table is not yet applied.
 */
async function openWindowEpisodes(
  client: PoolClient,
  organizationId: string,
  by: { athleteId: string } | { behaviourKey: string },
): Promise<string[]> {
  const table = await client.query<{ present: boolean }>(
    `select to_regclass('pilot.behaviour_observations_windows') is not null as present`,
  );
  if (!table.rows[0]?.present) return [];
  const open = await client.query<{ window_id: string; chances: number }>(
    `select window_id::text as window_id, chances from pilot.behaviour_observations_windows
      where organization_id = $1 and ${'athleteId' in by ? 'athlete_id' : 'behaviour_key'} = $2 and closed_at is null`,
    [organizationId, 'athleteId' in by ? by.athleteId : by.behaviourKey],
  );
  return open.rows.flatMap((window) => Array.from({ length: window.chances }, (_, index) =>
    windowEpisodeId(organizationId, window.window_id, index + 1)));
}

/**
 * The episodes of the taps, of one athlete or of one behaviour, whose pose draft is not closed: found by the report's own
 * draft_id, and left out of the same reads for the same reason. A stopped draft still hides its taps; closing it releases
 * them (App Overwatch 8128272936, Q1 A). None where the draft tables are not yet applied.
 */
async function openDraftEpisodes(
  client: PoolClient,
  organizationId: string,
  by: { athleteId: string } | { behaviourKey: string },
): Promise<string[]> {
  const table = await client.query<{ present: boolean }>(
    `select to_regclass('pilot.behaviour_observations_drafts') is not null as present`,
  );
  if (!table.rows[0]?.present) return [];
  const taps = await client.query<{ episode_id: string }>(
    `select distinct o.episode_id from pilot.behaviour_observations o
       join pilot.behaviour_observations_drafts d on d.organization_id = o.organization_id and d.draft_id = o.draft_id
      where o.organization_id = $1 and o.${'athleteId' in by ? 'athlete_id' : 'behaviour_key'} = $2 and d.closed_at is null`,
    [organizationId, 'athleteId' in by ? by.athleteId : by.behaviourKey],
  );
  return taps.rows.map((tap) => tap.episode_id);
}

/** One athlete's reports, newest first, as written: no evaluation, revisions included; an open window's or draft's taps left out. */
export async function listBehaviourObservations(
  organizationId: string,
  athleteId: string,
  limit = 200,
): Promise<BehaviourObservationRow[]> {
  // One snapshot for every read: a window or draft opened and tapped between them cannot slip its taps through.
  return withTransaction(async (client) => {
    await client.query('set transaction isolation level repeatable read, read only');
    const hidden = [
      ...await openWindowEpisodes(client, organizationId, { athleteId }),
      ...await openDraftEpisodes(client, organizationId, { athleteId }),
    ];
    const rows = await client.query<BehaviourObservationRow>(
      `${OBSERVATION_SELECT}
        where o.organization_id = $1 and o.athlete_id = $2 and o.episode_id <> all($4::text[])
        order by o.observed_at desc, o.created_at desc
        limit $3`,
      [organizationId, athleteId, Math.max(1, Math.min(500, Math.trunc(limit))), hidden],
    );
    return rows.rows;
  });
}

/**
 * Every live report of one behaviour in this gym, every athlete, oldest first,
 * for the tier engine (patterns/fromStore.ts, patternStanding.ts): the coach
 * pairs are judged on the gym's whole record of the behaviour. A report a
 * revision replaced is not read: the guard lets only its own coach revise it,
 * and once that coach's account goes both rows lose their observer, so the
 * engine could no longer tell the revision from a second call. Not read
 * either: the coach's note, any de-identified report (a purged athlete's), or
 * the taps of a sampled window or a pose draft still open (Overwatch 7085598624
 * point 2, 8128272936; both and the reports are read in one snapshot). No limit:
 * a cut-off list would count wrongly rather than fail.
 */
export async function listBehaviourReadingsForEvaluation(
  organizationId: string,
  behaviourKey: string,
): Promise<StoredBehaviourReading[]> {
  return withTransaction(async (client) => {
    await client.query('set transaction isolation level repeatable read, read only');
    return readBehaviourReadingsForEvaluation(client, organizationId, behaviourKey);
  });
}

/**
 * The same read on a client the caller holds inside its own REPEATABLE READ transaction, so other reads can share its one
 * snapshot (the knowledge ladder's writer reads its evidence mark and the gym's bars in it: knowledgeLadderWriter.ts).
 */
export async function readBehaviourReadingsForEvaluation(
  client: PoolClient,
  organizationId: string,
  behaviourKey: string,
): Promise<StoredBehaviourReading[]> {
  const hidden = [
    ...await openWindowEpisodes(client, organizationId, { behaviourKey }),
    ...await openDraftEpisodes(client, organizationId, { behaviourKey }),
  ];
  const rows = await client.query<StoredBehaviourReading>(
    `select o.observation_id, o.organization_id, o.athlete_id, o.behaviour_key, o.episode_id, o.session_key, o.task_context_key,
            o.task_constraint, o.fatigue_context, o.polarity, o.attribution_target, o.attribution_certainty,
            o.source_type, o.source_quality, o.interpretation, o.observer_account_id, o.supersedes_observation_id,
            o.observed_at
       from pilot.behaviour_observations o
      where o.organization_id = $1 and o.behaviour_key = $2 and o.deidentified_at is null and o.episode_id <> all($3::text[])
        and not exists (
          select 1 from pilot.behaviour_observations s
           where s.organization_id = o.organization_id and s.supersedes_observation_id = o.observation_id)
      order by o.observed_at, o.observation_id`,
    [organizationId, behaviourKey, hidden],
  );
  return rows.rows;
}

/**
 * The same reports for the lesson evaluator, with the replaced ones and every row that names one: the label step follows a
 * revision back to what it replaced, and the judging decides for itself what a row replaces (lessonJudgement.ts), because a
 * failed capture that names a reading takes nothing away. An open window's or draft's taps stay left out.
 */
export async function readBehaviourReadingsWithReplaced(
  client: PoolClient,
  organizationId: string,
  behaviourKey: string,
): Promise<StoredBehaviourReading[]> {
  const hidden = [
    ...await openWindowEpisodes(client, organizationId, { behaviourKey }),
    ...await openDraftEpisodes(client, organizationId, { behaviourKey }),
  ];
  const rows = await client.query<StoredBehaviourReading>(
    `select o.observation_id, o.organization_id, o.athlete_id, o.behaviour_key, o.episode_id, o.session_key, o.task_context_key,
            o.task_constraint, o.fatigue_context, o.polarity, o.attribution_target, o.attribution_certainty,
            o.source_type, o.source_quality, o.interpretation, o.observer_account_id, o.supersedes_observation_id,
            o.observed_at
       from pilot.behaviour_observations o
      where o.organization_id = $1 and o.behaviour_key = $2 and o.deidentified_at is null and o.episode_id <> all($3::text[])
      order by o.observed_at, o.observation_id`,
    [organizationId, behaviourKey, hidden],
  );
  return rows.rows;
}
