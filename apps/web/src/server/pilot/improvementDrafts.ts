/**
 * The writer and the read of pilot.improvement_drafts' first row (docs/current/SHADOW_IMPROVE_DESIGN.md 7.2, "Options
 * shown"; slice 12 of section 10, PR b; App Overwatch's GO 8252841291 items 14 to 16 and GO 8257046563 on #3005).
 * The route is app/api/pilot/shadow/options (slice 15b), through improvementOptionsAnswer.ts, which adds what a list does
 * not keep. The outcomes are improvementOutcomes.ts's (slice 13), which uses the gate and the key rule below.
 *
 * WHO. The roles of the SHADOW recommendation routes (DECISION_LOOP_ROLES), an active staff membership in this gym
 * (its role is the one used), then the athlete chokepoint, assertActorCanAccessAthlete: the writer on the athlete asked
 * for, the read on the athlete stored on the row. The read gives one answer for a list that is not there and one that
 * is not the reader's. The gym is always the signed-in person's.
 *
 * ORDER (GO 15). After the gate, a request key already used returns its draft as it was stored, even if a limit has
 * changed since; the same key with another athlete, target, gap or harder option is a conflict that names the draft, and
 * so is a key that an outcome used.
 * Only then is the list gathered (loadImprovementGatherWithLimits), never taken from the caller. A stopped list writes
 * nothing. Two requests with one key at once write one row, and both get it. When the gather stops, or the insert
 * writes nothing, the gate and then the key are looked at again before the answer (Overwatch 8260070274): a seat
 * that ended meanwhile is refused, and a draft another request saved with the key is returned in place of a stop.
 * A list that would be new is refused for a gap marked done or deferred, and for a retired behaviour name (Overwatch
 * 8299224777, 15, answer 2); one already stored comes back whatever became of either, also when another request stored
 * it in between.
 *
 * WHAT IS STORED. The list is copied field by field from fixed key names (KEEP), so a key the gather adds later is
 * dropped, never stored, and a shape it does not know is refused. No name, stop rule or coach-set words; a limit is
 * named by its name, and the row in force for each limit, from the same reading the list was made from, goes to
 * limit_rows only (GO 2, 5). A step with no library drill (named in words, or held only in its details) keeps no words:
 * "typed": true. Each option keeps the contact level the gather gives it, the higher of a drill's and its demand
 * level's (improvementLimits.ts optionContactLevel). The table counts the list's bytes, and its named refusal becomes one fixed message (GO 16). One audit row names the
 * draft, never the athlete (GO 3, as behaviourDrafts.ts auditDraft).
 */
import type { PoolClient } from 'pg';

import { type ActorIdentity, assertActorCanAccessAthlete } from './access';
import type { PilotRole } from './contracts';
import { query, queryOne, withTransaction } from './db';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from './errors';
import type { GatherResult } from './improvementGather';
import { type ImprovementGatherRequest, loadImprovementGatherWithLimits } from './improvementGatherLoader';
import { LIMIT_NAMES, type LimitName } from './improvementLimits';
import type { ImprovementLimitsReading } from './improvementLimitsLoader';
import { DECISION_LOOP_ROLES } from './shadowRoleSets';
import { writePilotAuditEvent } from './audit';

/**
 * Each version of how a list is drawn, and the SHA-256 of the files it names (improvementDrafts.test.ts lists them and
 * computes it): improvementGather.ts, improvementLimits.ts, their loaders and lib/drillCueRule.ts. The helpers they
 * import from other modules are not hashed: a change there that changes a list needs a new version by hand.
 * WHEN THE TEST GOES RED: a change that can change a list is a NEW version, added below with its hash, and the current
 * version moves to it; an old version's hash never changes. A change that cannot change any list (a comment, a type,
 * formatting) may instead re-pin the current version's hash, saying so in the PR.
 */
export const IMPROVEMENT_DRAFT_FINGERPRINTS: Readonly<Record<string, string>> = Object.freeze({
  'improve@1': '6280c8f786c7057184f81701d2f418d33753bfd0e5db0992badd783be20d4c38',
  // Parked drills (parkedDrills.ts) are left out.
  'improve@2': '3fdf1e957dd43b20f96ecb78ccd365525553f2430b1feca6f4dc4cd26cb4c131',
  // A hidden drill that a link, a harder option or earlier work names is said as hidden, and hidden drills are left out
  // of the uncoded count. One that only matches the skill code stays unsaid, as the library leaves it out.
  'improve@3': 'fcc8e28780d17768f805055c99d3db33e71a82568a969e0dc79db41b2b653122',
});
export const IMPROVEMENT_DRAFT_ENGINE = 'improve@3';
export const IMPROVEMENT_DRAFT_ALGORITHM_VERSION = `${IMPROVEMENT_DRAFT_ENGINE}+${IMPROVEMENT_DRAFT_FINGERPRINTS[IMPROVEMENT_DRAFT_ENGINE].slice(0, 12)}`;

export interface ImprovementDraftRequest extends ImprovementGatherRequest {
  athleteId: string;
  /** The gap the list was asked from, or null when the coach picked the target. */
  gapId: string | null;
  requestKey: string;
}

export interface ImprovementDraft {
  draftId: string;
  athleteId: string;
  createdAt: string;
  askedOn: string;
  targetChosenOn: string;
  target: ImprovementGatherRequest['target'];
  gapId: string | null;
  harderThan: ImprovementGatherRequest['harderThan'];
  algorithmVersion: string;
  ordering: 'unordered';
  /** As stored: see KEEP. */
  list: Record<string, unknown>;
  /** Each limit's row in force when the list was made, 'not_set' or 'not_read'. */
  limitRows: Record<LimitName, string>;
  /** Each listed option's name, read now from the version it names; null when the gym no longer holds that version. */
  names: Record<string, string | null>;
}

export type AskedDraft = { kind: 'stopped'; stop: Extract<GatherResult, { kind: 'stopped' }> }
  | { kind: 'listed'; created: boolean; draft: ImprovementDraft };

// The keys kept, at each depth; `true` keeps a value that is not an object, or a list of such values.
type Keep = true | { readonly [key: string]: Keep };
const FACTS = {
  gym: true, hidden: true, gymVersion: true, needsCue: true, assignable: true, skillCode: { primary: true, primaryMark: true, secondary: true },
  levelMarks: { level: true, authoringState: true, mark: true }, requiresCoachAuthorization: true,
} as const;
const OPTION: Keep = {
  key: true, identity: { kind: true, lineage: true, version: true, demandLevel: true }, currentVersion: true, otherVersionsListed: true,
  reasons: { via: true, code: true, mark: true, easierFor: true, drillLineage: true },
  earlier: { state: true, why: true, delivered: true, planned: true, not_delivered: true, unknown: true },
  limits: {
    key: true, kind: true, contactLevel: true, status: true, notOrdered: { reason: true, limit: true }, toConfirm: { limit: true },
    pastLimits: { limit: true, highestAllowedStage: true, optionLevel: true, most: true, answer: true },
  },
  drill: FACTS,
  workout: { requiresCoachAuthorization: true, steps: { ordinal: true, typed: true, drill: { lineage: true, version: true, demandLevel: true, ...FACTS } } },
};
const KEEP: Keep = {
  athleteIsMinor: true, askFor: true, options: OPTION, pastALimit: OPTION,
  notes: { note: true, count: true, lineage: true, version: true, demandLevel: true },
};

function kept(value: unknown, keep: Keep): unknown {
  if (Array.isArray(value)) return value.map((item) => kept(item, keep));
  if (keep === true) {
    if (value !== null && typeof value === 'object') throw new Error('improvement_draft_unknown_shape');
    return value;
  }
  if (value === null) return null;
  if (typeof value !== 'object') throw new Error('improvement_draft_unknown_shape');
  return Object.fromEntries(Object.entries(keep).filter(([key]) => key in value)
    .map(([key, inner]) => [key, kept((value as Record<string, unknown>)[key], inner)]));
}

/** The list as stored: a step with no library drill is marked typed, its words left out with every other name. */
export function storedList(result: Extract<GatherResult, { kind: 'listed' }>): Record<string, unknown> {
  const marked = (options: typeof result.options) => options.map((option) => (option.workout === null ? option : {
    ...option, workout: { ...option.workout, steps: option.workout.steps.map((step) => ({ ...step, typed: step.drill === null })) },
  }));
  return kept({ ...result, options: marked(result.options), pastALimit: marked(result.pastALimit) }, KEEP) as Record<string, unknown>;
}

/** Each limit's row in force, from the reading the list was made from. */
export function limitRowsOf(read: ImprovementLimitsReading): Record<LimitName, string> {
  const minor = read.reading?.minorLimits ?? 'unavailable';
  const cap = read.reading ? read.reading.contactCap : 'unavailable';
  const rows = {} as Record<LimitName, string>;
  for (const name of LIMIT_NAMES) {
    if (name === 'highest_allowed_stage' || name === 'max_hard_open_sessions_per_7_days') {
      rows[name] = cap === 'unavailable' ? 'not_read' : cap === null || cap[name] === null ? 'not_set' : cap.cap_id;
    } else {
      rows[name] = minor === 'unavailable' ? 'not_read' : minor.limits[name]?.limit_id ?? 'not_set';
    }
  }
  return rows;
}

/** The membership role this actor holds here, if it is staff and reaches the athlete; else null. */
export async function reaches(actor: ActorIdentity, athleteId: string): Promise<PilotRole | null> {
  if (!DECISION_LOOP_ROLES.includes(actor.role)) return null;
  const seat = await queryOne<{ role: PilotRole }>(
    `select om.role from pilot.organization_memberships om join pilot.accounts a on a.account_id = om.account_id
      where om.account_id = $1 and om.organization_id = $2 and om.active_flag and om.role = any($3::text[])
        and a.active_flag and a.deleted_at is null`,
    [actor.accountId, actor.organizationId, [...DECISION_LOOP_ROLES]],
  );
  if (!seat) return null;
  try {
    await assertActorCanAccessAthlete({ ...actor, role: seat.role }, athleteId);
    return seat.role;
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Forbidden')) return null;
    throw error;
  }
}

const notPermitted = () => new ForbiddenError('This account may not ask for options for this athlete.', 'IMPROVEMENT_DRAFT_NOT_PERMITTED');
export const hidden = () => new NotFoundError('That list of options was not found.', 'IMPROVEMENT_DRAFT_NOT_FOUND');
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// 1 to 200 printable ASCII characters, no space (Overwatch 8260070274). The table's own check (1 to 200 after btrim)
// takes more than this, so it never refuses a key the writer takes.
const REQUEST_KEY = /^[\x21-\x7e]{1,200}$/;
export function assertRequestKey(key: unknown): asserts key is string {
  if (typeof key !== 'string' || !REQUEST_KEY.test(key)) {
    throw new ValidationError('A request key of 1 to 200 printable ASCII characters, with no space, is required.', 'IMPROVEMENT_DRAFT_REQUEST_KEY');
  }
}
/** A key already used for something else. The draft is named only to a caller who could read it (the read's own rule). */
export async function keyReused(actor: ActorIdentity, used: { athlete_id: string; draft_id: string }): Promise<ConflictError> {
  const named = (await reaches(actor, used.athlete_id)) ? ` (${used.draft_id})` : '';
  return new ConflictError(`This request was already used for another list of options${named}.`, 'IMPROVEMENT_DRAFT_REQUEST_KEY_REUSED');
}

interface DraftRow {
  draft_id: string; athlete_id: string; created_at: string; asked_on: string; target_chosen_on: string; target_kind: 'behaviour' | 'energy';
  behaviour_key: string | null; gap_id: string | null; harder_lineage: string | null; harder_version: number | null;
  harder_level: 'A' | 'B' | 'C' | null; algorithm_version: string; ordering: 'unordered'; list: Record<string, unknown>;
  limit_rows: Record<LimitName, string> | null;
}
const FIELDS = `d.draft_id::text as draft_id, d.athlete_id, to_char(d.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as created_at,
  to_char(d.asked_on, 'YYYY-MM-DD') as asked_on, to_char(d.target_chosen_on, 'YYYY-MM-DD') as target_chosen_on, d.target_kind,
  d.behaviour_key, d.gap_id, d.harder_lineage, d.harder_version, d.harder_level, d.algorithm_version, d.ordering, d.list, d.limit_rows`;
const FIRST_ROW = `select ${FIELDS} from pilot.improvement_drafts d where d.organization_id = $1 and d.row_kind = 'asked'`;

function sameRequest(row: DraftRow, request: ImprovementDraftRequest): boolean {
  const { target, harderThan } = request;
  return row.athlete_id === request.athleteId && row.target_kind === target.kind
    && row.behaviour_key === (target.kind === 'behaviour' ? target.behaviourKey : null) && row.gap_id === request.gapId
    && row.harder_lineage === (harderThan?.lineage ?? null) && row.harder_version === (harderThan?.version ?? null)
    && row.harder_level === (harderThan?.demandLevel ?? null);
}

/** The draft as stored, with each option's name read now from its version. */
async function draftOf(organizationId: string, row: DraftRow): Promise<ImprovementDraft> {
  const listed = [...(row.list.options as unknown[]), ...(row.list.pastALimit as unknown[])] as Array<{ key: string; identity: { kind: string; lineage: string; version: number } }>;
  const named = await query<{ kind: string; lineage: string; version: number; name: string }>(
    `select 'drill' as kind, lineage_id as lineage, version, name from pilot.drill_library
      where organization_id = $1 and (lineage_id, version) in (select * from unnest($2::text[], $3::int[]))
     union all
     select 'workout', lineage_id, version, name from pilot.workout_templates
      where organization_id = $1 and (lineage_id, version) in (select * from unnest($4::text[], $5::int[]))`,
    [organizationId, ...(['drill', 'workout'] as const).flatMap((kind) => {
      const of = listed.filter((option) => option.identity.kind === kind);
      return [of.map((option) => option.identity.lineage), of.map((option) => option.identity.version)];
    })],
  );
  const name = (o: (typeof listed)[number]) => named.find((n) => n.kind === o.identity.kind && n.lineage === o.identity.lineage
    && n.version === o.identity.version)?.name ?? null;
  return {
    draftId: row.draft_id, athleteId: row.athlete_id, createdAt: row.created_at, askedOn: row.asked_on, targetChosenOn: row.target_chosen_on,
    target: row.target_kind === 'behaviour' ? { kind: 'behaviour', behaviourKey: row.behaviour_key as string } : { kind: 'energy' },
    gapId: row.gap_id,
    harderThan: row.harder_lineage === null ? null
      : { lineage: row.harder_lineage, version: row.harder_version as number, demandLevel: row.harder_level as 'A' | 'B' | 'C' },
    algorithmVersion: row.algorithm_version, ordering: row.ordering, list: row.list, limitRows: row.limit_rows as Record<LimitName, string>,
    names: Object.fromEntries(listed.map((option) => [option.key, name(option)])),
  };
}

/** A key used before: its draft, if this is the same request; a conflict naming the draft if it is another. */
async function repeatOf(actor: ActorIdentity, request: ImprovementDraftRequest): Promise<AskedDraft | null> {
  // One key for the whole gym, and an outcome keeps the one it was sent with: that row is never this request's list.
  const row = await queryOne<DraftRow & { row_kind: 'asked' | 'outcome' }>(
    `select ${FIELDS}, d.row_kind from pilot.improvement_drafts d where d.organization_id = $1 and d.request_key = $2`,
    [actor.organizationId, request.requestKey],
  );
  if (!row) return null;
  if (row.row_kind !== 'asked' || !sameRequest(row, request)) throw await keyReused(actor, row);
  return { kind: 'listed', created: false, draft: await draftOf(actor.organizationId, row) };
}

/** After the gather, before an answer that is not a new row: the gate again, then the key again. */
async function lookAgain(actor: ActorIdentity, request: ImprovementDraftRequest): Promise<AskedDraft | null> {
  if (!(await reaches(actor, request.athleteId))) throw notPermitted();
  return repeatOf(actor, request);
}

const OPEN_GAP = ['identified', 'assigned', 'in_progress'];

// The table's refusals the writer answers in words; any other is a fault.
const REFUSALS: Readonly<Record<string, () => Error>> = {
  pilot_improvement_drafts_list_size_check: () => new ValidationError('This list is too long to keep. Ask for it again with a narrower target.', 'IMPROVEMENT_DRAFT_LIST_TOO_LONG'),
  pilot_improvement_drafts_live_athlete: notPermitted,
  pilot_improvement_drafts_maker_of_this_gym: notPermitted,
  pilot_improvement_drafts_gap_fk: () => new NotFoundError('That gap was not found.', 'GAP_NOT_FOUND'),
  pilot_improvement_drafts_option_of_this_gym: () => new NotFoundError('That drill was not found at that level.', 'DRILL_NOT_FOUND'),
};

/** What a new list may be asked for. A gap that is not this athlete's is the table's own refusal (REFUSALS). */
async function assertAskable(client: PoolClient, organizationId: string, { athleteId, gapId, target }: ImprovementDraftRequest): Promise<void> {
  const statusOf = async (sql: string, params: unknown[]) => (await client.query<{ status: string }>(sql, params)).rows[0]?.status;
  const gap = gapId && await statusOf('select status from pilot.progression_gaps where organization_id = $1 and gap_id = $2 and athlete_id = $3', [organizationId, gapId, athleteId]);
  if (gap && !OPEN_GAP.includes(gap)) {
    const why = gap === 'deferred' ? 'This gap is deferred. Reopen it to ask from it.' : 'This gap is marked done, so no new list is made from it.';
    throw new ConflictError(`${why} Nothing was saved.`, 'IMPROVEMENT_DRAFT_GAP_NOT_OPEN');
  }
  if (target.kind === 'behaviour'
    && (await statusOf('select status from pilot.behaviour_keys where organization_id = $1 and behaviour_key = $2', [organizationId, target.behaviourKey])) !== 'active') {
    throw new ConflictError('That behaviour name is retired. Nothing was saved. Pick an active one.', 'IMPROVEMENT_DRAFT_BEHAVIOUR_RETIRED');
  }
}

/** Gathers a list for one athlete and keeps it as a draft (or returns the draft its request key already made). */
export async function askImprovementDraft(actor: ActorIdentity, request: ImprovementDraftRequest): Promise<AskedDraft> {
  const key = request.requestKey;
  assertRequestKey(key);
  const role = await reaches(actor, request.athleteId);
  if (!role) throw notPermitted();
  const repeat = await repeatOf(actor, request);
  if (repeat) return repeat;

  const { result, limits } = await loadImprovementGatherWithLimits(actor, request.athleteId, request);
  if (result.kind === 'stopped') return (await lookAgain(actor, request)) ?? { kind: 'stopped', stop: result };
  const { target, harderThan } = request;
  let row: DraftRow | undefined;
  try {
    row = await withTransaction(async (client) => {
      await assertAskable(client, actor.organizationId, request);
      const inserted = (await client.query<DraftRow>(
        `with d as (
           insert into pilot.improvement_drafts
             (organization_id, row_id, draft_id, row_kind, athlete_id, created_by_account_id, request_key, limit_rows, target_kind,
              behaviour_key, gap_id, harder_lineage, harder_version, harder_level, algorithm_version, ordering, list)
           select $1, id, id, 'asked', $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10, $11, $12, 'unordered', $13::jsonb from gen_random_uuid() id
           on conflict (organization_id, request_key) where request_key is not null do nothing
           returning *)
         select ${FIELDS} from d`,
        [actor.organizationId, request.athleteId, actor.accountId, key, JSON.stringify(limitRowsOf(limits)), target.kind,
          target.kind === 'behaviour' ? target.behaviourKey : null, request.gapId, harderThan?.lineage ?? null, harderThan?.version ?? null,
          harderThan?.demandLevel ?? null, IMPROVEMENT_DRAFT_ALGORITHM_VERSION, JSON.stringify(storedList(result))],
      )).rows[0];
      if (inserted) {
        await writePilotAuditEvent({
          event_type: 'create', actor_account_id: actor.accountId, actor_role: role, organization_id: actor.organizationId,
          entity_type: 'improvement_draft', entity_id: inserted.draft_id,
          details: { target_kind: target.kind, algorithm_version: IMPROVEMENT_DRAFT_ALGORITHM_VERSION },
        }, client);
      }
      return inserted;
    });
  } catch (error) {
    // Refused in words (assertAskable): another request with this key may have stored its list before that.
    const first = error instanceof ConflictError ? await lookAgain(actor, request) : null;
    if (first) return first;
    const { constraint } = (error ?? {}) as { constraint?: unknown };
    const refusal = typeof constraint === 'string' ? REFUSALS[constraint] : undefined;
    throw refusal ? refusal() : error;
  }
  if (!row) {
    // Nothing written: another request with this key committed first.
    const first = await lookAgain(actor, request);
    if (!first) throw new Error('improvement_draft_key_lost');
    return first;
  }
  return { kind: 'listed', created: true, draft: await draftOf(actor.organizationId, row) };
}

/** One draft, for staff who reach the athlete stored on it; any other answer is not found. */
export async function readImprovementDraft(actor: ActorIdentity, draftId: string): Promise<ImprovementDraft> {
  if (typeof draftId !== 'string' || !UUID.test(draftId)) throw hidden();
  const row = await queryOne<DraftRow>(`${FIRST_ROW} and d.row_id = $2::uuid`, [actor.organizationId, draftId]);
  if (!row || !(await reaches(actor, row.athlete_id))) throw hidden();
  return draftOf(actor.organizationId, row);
}
