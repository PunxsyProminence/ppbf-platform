/**
 * The outcome of a list of options (docs/current/SHADOW_IMPROVE_DESIGN.md 7.2, "Accept, once"; slice 13 of section 10;
 * App Overwatch's GO 8299785007 and 8299864730 on #3005): one row of pilot.improvement_drafts that names the draft, and
 * is never edited: one option is accepted, or the list is closed without one.
 * Called by app/api/pilot/shadow/options/accept and .../close, and by no page yet.
 *
 * WHO. The gate of the draft's own read (improvementDrafts.ts reaches), on the athlete stored on the draft, and its one
 * answer for a list that is not there and one that is not the reader's. It is asked before the transaction, and inside it
 * after everything this may have waited for: the draft's lock, then the insert, which can wait for the request key and for
 * the account of whoever answers. A seat or an athlete that goes in between gets the same answer, and nothing is written.
 *
 * THE LOCKS. Each but the gym's drills waits for at most 2 seconds, and what is stored is read in a later statement.
 * First the draft's first row, FOR UPDATE: two outcomes for one draft come one after the other, and the second sees the
 * first. A close takes no other. An acceptance goes on in the order of 7.2: every version of the option's drills and of
 * the workout, the gym's own rows of those drills, the athlete, the athlete's medical restrictions; then it reads the
 * option and every limit again. So what it checks is what holds when it is stored. It does not wait for a gym drill that
 * is being changed: today's workout issue moves several of them to a newer version in an order of its own
 * (workoutTemplates.ts), and a wait could end that issue in a deadlock. When a request ends there, or the database ends
 * it for the time limit or a deadlock, nothing of it is written and the person is told to try again. The final purge
 * wants the drafts only of an athlete already marked deleted, whom both refuse without waiting, so they do not deadlock
 * over an athlete. One may wait for the other, and when the purge is done no list or outcome names the athlete.
 *
 * WHAT IS STORED. Who answered, when, the request's key, and the coach's reason as a code when they gave one
 * (improvementReasons.ts). A close: which of the two ways; it checks no limit. An acceptance: the option, its contact
 * level, each limit's row in force, what the coach confirmed as codes, and the coach's decision record, which is made
 * with it: the recommendation, the decision on it, the record and the outcome are stored together or not at all. One
 * audit row names the draft and what was done, never the athlete, a decision, a recommendation, a limit, a reason or the
 * key: a kept audit row that named one would lead from a purged draft back to a child.
 */
import type { PoolClient } from 'pg';

import { breaksCueRule, isConditioningLabel } from '../../lib/drillCueRule';
import type { ActorIdentity } from './access';
import type { ContactStage } from './athleteContactCaps';
import { writePilotAuditEvent } from './audit';
import type { PilotRole } from './contracts';
import { query, queryOne, readOnClient, withTransaction } from './db';
import { ConflictError, NotFoundError, ValidationError } from './errors';
import { assertRequestKey, hidden, keyReused, limitRowsOf, reaches, UUID } from './improvementDrafts';
import { gatherOptionKey, type GymStanding, type OptionIdentity } from './improvementGather';
import {
  checkImprovementLimits, type ConfirmedLimit, type DrillContact, type ImprovementLimitsResult, type ImprovementOption, LIMIT_NAMES, type LimitName,
  optionContactLevel, type OptionLimits, type PastLimit, SCALE_LEVELS, type ScaleLevel,
} from './improvementLimits';
import { loadImprovementLimits } from './improvementLimitsLoader';
import { ACCEPT_REASONS, type AcceptReason, CLOSE_REASONS, type CloseReason, reasonOf } from './improvementReasons';
import { PARKED_DRILL_LINEAGES } from './parkedDrills';
import { recordDecision } from './shadowDecisions';
import { createProvisionalRecommendation, decideOnRecommendation } from './shadowRecommendations';
import { getWorkoutTemplateWithItems, resolveTemplateStepsAsIssued } from './workoutTemplates';

/** None of the options, or other work the coach picked by hand. */
export const CLOSED_AS = ['none', 'something_else'] as const;
export type ClosedAs = (typeof CLOSED_AS)[number];

export interface CloseDraftRequest {
  draftId: string;
  requestKey: string;
  closedAs: ClosedAs;
  /** One tap, and never required. */
  reason?: CloseReason | null;
}

export interface ClosedDraft {
  /** False when this request had already closed it: nothing was written. */
  created: boolean;
  outcomeId: string;
  draftId: string;
  closedAs: ClosedAs;
  reason: CloseReason | null;
  closedOn: string;
}

interface StoredRow {
  row_id: string;
  draft_id: string;
  athlete_id: string;
  row_kind: 'asked' | 'outcome';
  request_key: string | null;
  outcome: 'accepted' | 'closed' | null;
  closed_as: ClosedAs | null;
  /** A code of improvementReasons.ts: one to accept, or one to close. */
  reason: AcceptReason | CloseReason | null;
  decided_on: string | null;
  option_kind: OptionIdentity['kind'] | null;
  option_lineage: string | null;
  option_version: number | null;
  option_demand_level: ScaleLevel | null;
  option_contact_level: ContactStage | null;
  option_from_full_list: boolean | null;
  decision_id: string | null;
}
const STORED = `row_id::text as row_id, draft_id::text as draft_id, athlete_id, row_kind, request_key, outcome, closed_as, reason,
  to_char(decided_on, 'YYYY-MM-DD') as decided_on, option_kind, option_lineage, option_version, option_demand_level,
  option_contact_level, option_from_full_list, decision_id::text as decision_id`;
// This draft's outcome, and the row this key was used for: none, one or two rows.
const STORED_FOR = `select ${STORED} from pilot.improvement_drafts
  where organization_id = $1 and ((draft_id = $2::uuid and row_kind = 'outcome') or request_key = $3)`;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
/** Refuses a field nobody reads, so a caller never believes one was kept. */
export function onlyThese(request: unknown, fields: readonly string[]): void {
  if (!isRecord(request)) throw new ValidationError('This request could not be read.', 'IMPROVEMENT_OUTCOME_REQUEST_INVALID');
  if (Object.keys(request).some((field) => !fields.includes(field))) {
    throw new ValidationError('This request has a field that is not used here.', 'IMPROVEMENT_OUTCOME_UNKNOWN_FIELD');
  }
}

/** A row's id as the table writes it; what cannot be one is a list that is not there. */
export function draftIdOf(value: unknown): string {
  if (typeof value !== 'string' || !UUID.test(value)) throw hidden();
  return value.toLowerCase();
}

/** Lock 1 of section 7.2. False when the row no longer names the athlete access was asked for, or is a purged one. */
async function lockDraft(client: PoolClient, organizationId: string, draftId: string, athleteId: string): Promise<boolean> {
  await client.query(`set local lock_timeout = '2s'`);
  const { rows } = await client.query<{ athlete_id: string; deidentified: boolean }>(
    `select athlete_id, deidentified_at is not null as deidentified from pilot.improvement_drafts
      where organization_id = $1 and row_id = $2::uuid and row_kind = 'asked' for update`,
    [organizationId, draftId],
  );
  return rows[0]?.athlete_id === athleteId && !rows[0].deidentified;
}

const ALREADY = {
  none: 'This list was already closed: none of the options',
  something_else: 'This list was already closed: something else was chosen',
  accepted: 'An option on this list was already accepted',
} as const;
const alreadyAnswered = (stored: StoredRow) => new ConflictError(
  `${ALREADY[stored.outcome === 'accepted' ? 'accepted' : stored.closed_as as ClosedAs]} (${stored.row_id}).`, 'IMPROVEMENT_DRAFT_ALREADY_ANSWERED',
);
/** The reason sent, when this list of them has it; null for none. */
function assertReason<T extends string>(list: Readonly<Record<T, string>>, sent: unknown): T | null {
  const reason = reasonOf(list, sent);
  if (reason === undefined) throw new ValidationError('That reason is not one of those a coach can pick here.', 'IMPROVEMENT_OUTCOME_REASON');
  return reason;
}
export const tryAgain = () => new ConflictError('Something else was being saved at the same moment. Nothing was saved. Try again.', 'IMPROVEMENT_DRAFT_TRY_AGAIN');

const NO_LONGER_MAY = ['pilot_improvement_drafts_live_athlete', 'pilot_improvement_drafts_maker_of_this_gym',
  'pilot_improvement_issues_live_athlete', 'pilot_improvement_issues_issuer_of_this_gym'];
/** What the database ended or refused, in the words a person is given; anything else is a fault. */
export function asAnswer(error: unknown): unknown {
  const { code, constraint } = (error ?? {}) as { code?: unknown; constraint?: unknown };
  if (code === '40P01' || code === '55P03' || code === '40001') return tryAgain();
  // A read failed and its loader went on, so the transaction had already ended (acceptImprovementOption).
  if (code === '25P02') return new ConflictError('Something could not be read just now. Nothing was saved. Try again.', 'IMPROVEMENT_DRAFT_TRY_AGAIN');
  // The athlete was deleted, or this person's seat ended, after access was last asked.
  if (NO_LONGER_MAY.includes(constraint as string)) return hidden();
  return error;
}

/** Another list's request took this key while this one waited for it: what this one wrote is undone, then it is answered. */
class KeyTaken extends Error {}
type StillReaches = () => Promise<PilotRole>;

/**
 * One outcome for one draft. Under the draft's lock, with access asked again, what is stored answers first: `repeat` turns
 * the outcome this same request stored into its first result (null: it is another request). Otherwise `write` runs.
 */
async function once<T>(
  actor: ActorIdentity, draftId: string, requestKey: string, repeat: (stored: StoredRow) => T | null,
  write: (client: PoolClient, athleteId: string, stillReaches: StillReaches) => Promise<T>,
): Promise<T> {
  const draft = await queryOne<{ athlete_id: string }>(
    `select athlete_id from pilot.improvement_drafts where organization_id = $1 and row_id = $2::uuid and row_kind = 'asked'`,
    [actor.organizationId, draftId],
  );
  if (!draft || !(await reaches(actor, draft.athlete_id))) throw hidden();
  const underLock = (orWrite: typeof write) => withTransaction(async (client) => {
    const stillReaches = async () => {
      const role = await readOnClient(client, () => reaches(actor, draft.athlete_id));
      if (!role) throw hidden();
      return role;
    };
    if (!(await lockDraft(client, actor.organizationId, draftId, draft.athlete_id))) throw hidden();
    await stillReaches();
    const stored = (await client.query<StoredRow>(STORED_FOR, [actor.organizationId, draftId, requestKey])).rows;
    const outcome = stored.find((row) => row.row_kind === 'outcome' && row.draft_id === draftId);
    const first = outcome?.request_key === requestKey ? repeat(outcome) : null;
    if (first) return first;
    if (outcome) throw alreadyAnswered(outcome);
    if (stored[0]?.draft_id === draftId) {
      throw new ConflictError('This request was already used to ask for this list. Send the answer as a new request.', 'IMPROVEMENT_DRAFT_REQUEST_KEY_REUSED');
    }
    if (stored[0]) throw await readOnClient(client, () => keyReused(actor, stored[0]));
    return orWrite(client, draft.athlete_id, stillReaches);
  });
  try {
    return await underLock(write).catch((error: unknown) => {
      if (!(error instanceof KeyTaken)) throw error;
      // Its key names a list now. If that one was purged in between, the key is free again: the person can send it again.
      return underLock(() => { throw tryAgain(); });
    });
  } catch (error) {
    throw asAnswer(error);
  }
}

/** The outcome row, then its audit row, which names the draft and never the athlete, a decision, a limit or the key. */
async function writeOutcome(
  client: PoolClient, actor: ActorIdentity, stillReaches: StillReaches, row: Readonly<Record<string, unknown>>, details: Record<string, string>,
): Promise<StoredRow> {
  const columns = { organization_id: actor.organizationId, row_kind: 'outcome', created_by_account_id: actor.accountId, ...row };
  const names = Object.keys(columns);
  const inserted = (await client.query<StoredRow>(
    `insert into pilot.improvement_drafts (${names.join(', ')}) values (${names.map((_, at) => `$${at + 1}`).join(', ')})
     on conflict (organization_id, request_key) where request_key is not null do nothing
     returning ${STORED}`,
    Object.values(columns),
  )).rows[0];
  if (!inserted) throw new KeyTaken();
  // The table asked who this is before the insert waited, for its key or for the account.
  const role = await stillReaches();
  await writePilotAuditEvent({
    event_type: 'update', actor_account_id: actor.accountId, actor_role: role, organization_id: actor.organizationId,
    entity_type: 'improvement_draft', entity_id: inserted.draft_id, details,
  }, client);
  return inserted;
}

/** Closes a list without accepting an option. The same request again returns the first result and writes nothing. */
export async function closeImprovementDraft(actor: ActorIdentity, request: CloseDraftRequest): Promise<ClosedDraft> {
  onlyThese(request, ['draftId', 'requestKey', 'closedAs', 'reason']);
  const { requestKey, closedAs } = request;
  assertRequestKey(requestKey);
  if (!CLOSED_AS.includes(closedAs)) throw new ValidationError('Say how the list was closed: none, or something else.', 'IMPROVEMENT_DRAFT_CLOSED_AS');
  const reason = assertReason(CLOSE_REASONS, request.reason);
  const draftId = draftIdOf(request.draftId);
  return once(
    actor, draftId, requestKey, (stored) => (stored.closed_as === closedAs ? closedDraft(stored, false) : null),
    async (client, athleteId, stillReaches) => closedDraft(await writeOutcome(
      client, actor, stillReaches, { draft_id: draftId, athlete_id: athleteId, request_key: requestKey, outcome: 'closed', closed_as: closedAs, reason },
      { outcome: 'closed', closed_as: closedAs },
    ), true),
  );
}

const closedDraft = (row: StoredRow, created: boolean): ClosedDraft => ({
  created, outcomeId: row.row_id, draftId: row.draft_id, closedAs: row.closed_as as ClosedAs, reason: row.reason as CloseReason | null, closedOn: row.decided_on as string,
});

/** One option to accept: a drill version at one of its levels, or a workout version. */
export interface AcceptOptionRequest {
  draftId: string;
  requestKey: string;
  option: OptionIdentity;
  /** The limit rows the coach last saw: the list's, or those of the last `to_confirm` answer. */
  limitRows: Record<LimitName, string>;
  /** Heat and supervision: fits or does_not_fit. A contact limit this option passes: confirmed. */
  confirmations: Array<{ limit: LimitName; answer: 'fits' | 'does_not_fit' | 'confirmed' }>;
  /** The coach goes on without a 7-day number, for a minor and sparring-level work. */
  withoutSevenDayNumber: boolean;
  recommendationText: string;
  expectedOutcome: string;
  /** One tap, and never required. */
  reason?: AcceptReason | null;
}

/** How one drill of the option stands in the gym's own drills: it can be accepted in any of these. */
export interface DrillStanding { lineage: string; version: number; gym: GymStanding; needsCue: boolean }

export type AcceptAnswer =
  | { kind: 'stopped'; stop: Extract<ImprovementLimitsResult, { kind: 'stopped' }> }
  | {
      /** Nothing was written: the same request with these answers accepts. */
      kind: 'to_confirm';
      limitRows: Record<LimitName, string>;
      changed: LimitName[];
      /** Limits this option passes today that the coach has not been shown for it. */
      pastLimits: PastLimit[];
      /** Limits only the coach can say the option fits. */
      toAnswer: ConfirmedLimit[];
      /** A minor, work at a sparring level, and no 7-day number set. */
      noSevenDayNumber: boolean;
    }
  | {
      kind: 'accepted';
      /** False when this request had already accepted it: nothing was written. */
      created: boolean;
      acceptanceId: string;
      draftId: string;
      option: OptionIdentity & { contactLevel: ContactStage; fromFullList: boolean };
      decisionId: string | null;
      reason: AcceptReason | null;
      acceptedOn: string;
      /** As things stood when it was accepted; null for a request that had accepted it before. */
      standing: { drills: DrillStanding[]; limits: OptionLimits } | null;
    };

/** What the gym holds today for one option. Read before the locks, to know what to lock, and again after them. */
export interface OptionToday {
  /** The lineage's current version, as the library lists it: null when there is none, or the drill is hidden. */
  currentVersion: number | null;
  /** The same, whether the drill is hidden or not. */
  newestVersion: number | null;
  /** The option's drills, each at the version and level it would be issued at: one for a drill, one a step for a workout. */
  drills: Array<{ lineage: string; version: number; demandLevel: ScaleLevel | null } | null>;
  contact: ImprovementOption;
  standing: DrillStanding[];
  /** For a drill: the gym's own drill that runs this version, which is what an assignment names. */
  gymDrillId: string | null;
  /** For a workout: the template row of this version, which is what an issue names. */
  templateId: string | null;
}
/** The library drills an option is on, by lineage: what to lock. */
export const lineagesOf = (facts: OptionToday | null) => [...new Set((facts?.drills ?? []).flatMap((drill) => (drill ? [drill.lineage] : [])))].sort();
interface DrillToday { drill_id: string; lineage_id: string; version: number; current: boolean; contact_level: string; discipline: string; levels: Record<string, string>; cues: string[] }

const TABLES = { drill: ['pilot.drill_library', 'drill_id'], workout: ['pilot.workout_templates', 'template_id'] } as const;

/** A hidden drill is not in the library's lists, so it has no current version here (REVIEW 8299813540, point 4). */
export const isHidden = (lineage: string) => Object.hasOwn(PARKED_DRILL_LINEAGES, lineage);

export async function optionToday(org: string, option: OptionIdentity): Promise<OptionToday | null> {
  const [table, id] = TABLES[option.kind];
  const versions = await query<{ id: string; version: number; current: boolean }>(
    `select ${id} as id, version, active and superseded_at is null as current from ${table}
      where organization_id = $1 and lineage_id = $2 order by version desc`, [org, option.lineage]);
  const held = versions.find((row) => row.version === option.version);
  if (!held) return null;
  const newestVersion = versions.find((row) => row.current)?.version ?? null;
  const currentVersion = option.kind === 'drill' && isHidden(option.lineage) ? null : newestVersion;

  const template = option.kind === 'workout' ? await getWorkoutTemplateWithItems(org, held.id) : null;
  // The steps as an issue would name them, as the list was made (improvementGatherLoader.ts).
  const items = template ? await resolveTemplateStepsAsIssued(org, template.items) : null;
  const ids = items ? items.flatMap((item) => (item.drill_id === null ? [] : [item.drill_id])) : [held.id];
  const drills = await query<DrillToday>(
    `select d.drill_id, d.lineage_id, d.version, d.active and d.superseded_at is null as current, d.contact_level, d.discipline,
            coalesce((select jsonb_object_agg(s.scale_level, s.contact_level) from pilot.drill_scale_levels s
                       where s.organization_id = d.organization_id and s.drill_id = d.drill_id), '{}'::jsonb) as levels,
            array(select c.cue_text from pilot.drill_cues c where c.organization_id = d.organization_id and c.drill_id = d.drill_id) as cues
       from pilot.drill_library d where d.organization_id = $1 and d.drill_id = any($2::text[])`, [org, ids]);
  const gymDrills = await query<GymDrill & { lineage_id: string }>(
    `select g.drill_id, l.lineage_id, l.version, g.active, g.cues from pilot.drills g
       join pilot.drill_library l on l.organization_id = g.organization_id and l.drill_id = g.reference_drill_id
      where g.organization_id = $1 and l.lineage_id = any($2::text[])`, [org, drills.map((drill) => drill.lineage_id)]);
  const byId = (drillId: string | null) => (drillId === null ? null : drills.find((drill) => drill.drill_id === drillId) ?? null);
  const contactOf = (drill: DrillToday | null, scaleLevel: ScaleLevel | null) => ({
    drillLevel: (drill?.contact_level ?? null) as ContactStage | null, scaleLevel, demandLevels: (drill?.levels ?? {}) as DrillContact['demandLevels'],
  });
  const key = gatherOptionKey(option);
  return {
    currentVersion, newestVersion,
    drills: items ? items.map((item) => {
      const drill = byId(item.drill_id);
      return drill && { lineage: drill.lineage_id, version: drill.version, demandLevel: item.scale_level as ScaleLevel | null };
    }) : [{ lineage: option.lineage, version: option.version, demandLevel: option.demandLevel }],
    contact: items ? {
      key, kind: 'workout',
      items: items.map((item) => ({ ...contactOf(byId(item.drill_id), item.scale_level as ScaleLevel | null), storedLevel: item.contact_level as ContactStage, freeText: byId(item.drill_id) === null })),
    } : { key, kind: 'drill', ...contactOf(drills[0], option.demandLevel) },
    standing: drills.map((drill) => standingOf(drill, gymDrills.filter((row) => row.lineage_id === drill.lineage_id))),
    gymDrillId: items ? null : runs(drills[0], gymDrills)?.drill_id ?? null,
    templateId: items ? held.id : null,
  };
}
interface GymDrill { drill_id: string; version: number; active: boolean; cues: string[] | null }

/** The gym's drill that runs this version: one that meets the cue rule, when there is one. */
function runs(drill: DrillToday, gymDrills: GymDrill[]): GymDrill | undefined {
  const onThis = gymDrills.filter((row) => row.active && row.version === drill.version);
  return onThis.find((row) => !breaksCueRule({ conditioning: isConditioningLabel(drill.discipline), cues: row.cues ?? [] })) ?? onThis[0];
}

/** As the list says it (improvementGather.ts drillFacts). */
function standingOf(drill: DrillToday, gymDrills: GymDrill[]): DrillStanding {
  const own = runs(drill, gymDrills);
  return {
    lineage: drill.lineage_id, version: drill.version,
    gym: own ? 'runs_this_version' : gymDrills.some((row) => row.active) ? 'runs_another_version' : gymDrills.length > 0 ? 'retired_by_gym'
      : drill.current && !isHidden(drill.lineage_id) ? 'not_in_gym_drills_yet' : 'cannot_be_picked',
    needsCue: breaksCueRule({ conditioning: isConditioningLabel(drill.discipline), cues: own ? own.cues ?? [] : drill.cues }),
  };
}

/**
 * Locks 2 to 5 of section 7.2, in its order; the gym's drills without waiting (the head of this file), and the athlete too:
 * today's assign holds the athlete and waits for a drill, so a request that held the drills and waited for the athlete would
 * close a circle, which the database ends on either side. Every version of a lineage, so that an edit of the current one waits too.
 * `bringUp`: the lineages whose own drill the caller brings up to a newer version, which takes the row for itself, but for
 * a card being given out on it: that looks at the athlete and then at this row, and would wait here for a request that waits for it.
 * Whether the athlete was deleted meanwhile is for the caller to ask again, with access.
 */
export async function lockOption(client: PoolClient, org: string, athleteId: string, option: OptionIdentity, lineages: string[], bringUp: string[] = []): Promise<void> {
  const library = `from pilot.drill_library where organization_id = $1 and lineage_id = any($2::text[])`;
  await client.query(`select 1 ${library} order by drill_id for share`, [org, lineages]);
  if (option.kind === 'workout') {
    await client.query('select 1 from pilot.workout_templates where organization_id = $1 and lineage_id = $2 order by template_id for share', [org, option.lineage]);
  }
  const gymDrills = `select 1 from pilot.drills where organization_id = $1 and reference_drill_id in (select drill_id ${library}) order by drill_id for`;
  if (bringUp.length > 0) await client.query(`${gymDrills} no key update nowait`, [org, bringUp]);
  await client.query(`${gymDrills} share nowait`, [org, lineages]);
  await client.query('select 1 from pilot.athletes where organization_id = $1 and athlete_id = $2 for update nowait', [org, athleteId]);
  await client.query('select 1 from pilot.medical_restrictions where organization_id = $1 and athlete_id = $2 order by restriction_id for share', [org, athleteId]);
}

export type LimitAnswers = Readonly<Record<LimitName, readonly string[]>>;
/** PostgreSQL text cannot hold it. */
const NUL = '\u0000';
/** The answers an acceptance takes about each limit. */
const ANSWERS: LimitAnswers = {
  heat_exposure_minutes_per_session: ['fits', 'does_not_fit'], supervision: ['fits', 'does_not_fit'], weight_cut_max_percent_body_weight: [],
  highest_allowed_stage: ['confirmed'], max_hard_open_sessions_per_7_days: ['confirmed'],
};
/** The limits the coach was shown, each by its row, and at most one answer about each. */
export function assertLimitAnswers(limitRows: unknown, confirmations: unknown, allowed: LimitAnswers): void {
  if (!isRecord(limitRows) || Object.keys(limitRows).length !== LIMIT_NAMES.length || LIMIT_NAMES.some((name) => typeof limitRows[name] !== 'string')) {
    throw new ValidationError('Send the limits the coach was shown.', 'IMPROVEMENT_OPTION_LIMITS_INVALID');
  }
  if (!Array.isArray(confirmations) || new Set(confirmations.map((c) => (c as { limit?: unknown } | null)?.limit)).size !== confirmations.length
    || confirmations.some((c) => !isRecord(c) || Object.keys(c).length !== 2 || typeof c.limit !== 'string' || !Object.hasOwn(allowed, c.limit)
      || !allowed[c.limit as LimitName].includes(c.answer as string))) {
    throw new ValidationError('An answer about a limit was not understood.', 'IMPROVEMENT_OPTION_CONFIRMATIONS_INVALID');
  }
}
/** The request's own shape, before anything is read. */
function assertAcceptRequest(request: AcceptOptionRequest): void {
  onlyThese(request, ['draftId', 'requestKey', 'option', 'limitRows', 'confirmations', 'withoutSevenDayNumber', 'recommendationText', 'expectedOutcome', 'reason']);
  const { option } = request;
  const invalid = (message: string, code: string) => new ValidationError(message, code);
  if (!isRecord(option) || (option.kind !== 'drill' && option.kind !== 'workout') || typeof option.lineage !== 'string' || !option.lineage || option.lineage.includes(NUL)
    || !Number.isInteger(option.version) || option.version < 1 || Object.keys(option).length !== 4
    || !(option.demandLevel === null || (option.kind === 'drill' && SCALE_LEVELS.includes(option.demandLevel)))) {
    throw invalid('Say which drill, at which version and level, or which workout version, is accepted.', 'IMPROVEMENT_OPTION_INVALID');
  }
  if (option.kind === 'drill' && option.demandLevel === null) {
    throw invalid('Say at which level, A, B or C. A drill that has none cannot be accepted here.', 'IMPROVEMENT_OPTION_HAS_NO_LEVEL');
  }
  assertLimitAnswers(request.limitRows, request.confirmations, ANSWERS);
  if (typeof request.withoutSevenDayNumber !== 'boolean') throw invalid('Say whether the coach goes on without a 7-day number.', 'IMPROVEMENT_OPTION_CONFIRMATIONS_INVALID');
  // The lengths the recommendation route takes.
  for (const [text, most] of [[request.recommendationText, 4000], [request.expectedOutcome, 2000]] as const) {
    if (typeof text === 'string' && text.includes(NUL)) throw invalid('A text has a character that cannot be saved.', 'IMPROVEMENT_OPTION_TEXT');
    if (typeof text !== 'string' || text.trim() === '' || text.length > most) {
      throw invalid('Say what the coach will work on, in at most 4000 characters, and what they expect from it, in at most 2000.', 'IMPROVEMENT_OPTION_TEXT');
    }
  }
}

const optionNotFound = () => new NotFoundError("That drill or workout is not on this list or in the gym's library.", 'IMPROVEMENT_OPTION_NOT_FOUND');
const replaced = () => new ConflictError('This option has changed since the list was made. Nothing was saved. Ask for a new list.', 'IMPROVEMENT_OPTION_REPLACED');

/** The same current version as the list showed, and for a workout the same drill, version and level at each step. */
export function isAsListed(listed: ListedOption, today: OptionToday): boolean {
  const shown = listed.workout?.steps.map((step) => step.drill && [step.drill.lineage, step.drill.version, step.drill.demandLevel]);
  const now = today.drills.map((drill) => drill && [drill.lineage, drill.version, drill.demandLevel]);
  return today.currentVersion === listed.currentVersion && (!shown || JSON.stringify(shown) === JSON.stringify(now));
}

/** Whether the list showed this option as it is today; throws when it is neither on the list nor a drill of the library. */
function listedOrFromLibrary(list: StoredList, option: OptionIdentity, today: OptionToday | null): ListedOption | null {
  const key = gatherOptionKey(option);
  const listed = [...list.options, ...list.pastALimit].find((row) => row.key === key) ?? null;
  if (!today) throw listed ? replaced() : optionNotFound();
  if (listed) {
    if (!isAsListed(listed, today)) throw replaced();
    return listed;
  }
  if (option.kind === 'workout' || today.currentVersion === null) throw optionNotFound();
  if (today.currentVersion !== option.version) {
    throw new ConflictError('This is not the version of the drill that the library has. Nothing was saved. Pick it again.', 'IMPROVEMENT_OPTION_NOT_CURRENT');
  }
  return null;
}
interface ListedOption {
  key: string; currentVersion: number | null; limits: { pastLimits: Array<{ limit: LimitName }> };
  workout: { steps: Array<{ drill: { lineage: string; version: number; demandLevel: ScaleLevel | null } | null }> } | null;
}
/** What accepting reads of a stored list (improvementDrafts.ts KEEP). */
export interface StoredList { options: ListedOption[]; pastALimit: ListedOption[] }

/**
 * Accepts one option: the recommendation, the decision on it, the coach's decision record, the outcome and the audit row,
 * all or none. What the gym holds and every limit are read again after the locks, and what the coach has not seen or
 * answered comes back instead, with nothing written. Being past a limit refuses nothing (OD-2026-10-10-004, ruling 2).
 */
export async function acceptImprovementOption(actor: ActorIdentity, request: AcceptOptionRequest): Promise<AcceptAnswer> {
  assertAcceptRequest(request);
  const { requestKey, option } = request;
  assertRequestKey(requestKey);
  const reason = assertReason(ACCEPT_REASONS, request.reason);
  const draftId = draftIdOf(request.draftId);
  const org = actor.organizationId;
  const again = (stored: StoredRow): AcceptAnswer | null => (stored.outcome === 'accepted' && stored.option_kind === option.kind && stored.option_lineage === option.lineage
    && stored.option_version === option.version && stored.option_demand_level === option.demandLevel ? accepted(stored, null) : null);
  return once<AcceptAnswer>(actor, draftId, requestKey, again, async (client, athleteId, stillReaches) => {
    // Written once with the list, and emptied only by the purge, which the lock holds off.
    const draft = (await client.query<{ list: StoredList; limit_rows: Record<LimitName, string> }>(
      'select list, limit_rows from pilot.improvement_drafts where organization_id = $1 and row_id = $2::uuid', [org, draftId])).rows[0];
    const read = () => readOnClient(client, () => optionToday(org, option));
    const planned = await read();
    await lockOption(client, org, athleteId, option, lineagesOf(planned));
    const role = await stillReaches();
    const today = await read();
    if (JSON.stringify(lineagesOf(today)) !== JSON.stringify(lineagesOf(planned))) throw tryAgain();
    const listed = listedOrFromLibrary(draft.list, option, today);
    const contact = (today as OptionToday).contact;
    const level = optionContactLevel(contact);
    if (level === null || level === 'not_known') {
      throw contact.kind === 'workout'
        ? new ConflictError('The contact level of this workout is not known, so it cannot be accepted here.', 'IMPROVEMENT_OPTION_LEVEL_NOT_KNOWN')
        : optionNotFound();
    }

    const reading = await readOnClient(client, () => loadImprovementLimits(actor, athleteId));
    // The loaders turn a read that failed into "unavailable". On a transaction it has also ended it: this then throws.
    await client.query('select 1');
    const limitRows = limitRowsOf(reading);
    const changed = LIMIT_NAMES.filter((name) => request.limitRows[name] !== limitRows[name]);
    // An answer is for the row the coach saw: one about a limit that changed since does not count.
    const answers = request.confirmations.filter((c) => !changed.includes(c.limit));
    const checked = checkImprovementLimits({
      reading: reading.reading, hardOpenDaysIn7: reading.hardOpenDaysIn7, options: [contact],
      confirmations: answers.flatMap((c) => (c.answer === 'confirmed' ? [] : [{ optionKey: contact.key, limitType: c.limit as ConfirmedLimit, limitId: limitRows[c.limit], answer: c.answer }])),
    });
    if (checked.kind === 'stopped') return { kind: 'stopped', stop: checked };
    const limits = checked.options[0];
    const shown = (limit: LimitName) => answers.some((c) => c.limit === limit)
      || (limitRows[limit] === draft.limit_rows[limit] && listed?.limits.pastLimits.some((past) => past.limit === limit));
    const pastLimits = limits.pastLimits.filter((past) => !shown(past.limit));
    const toAnswer = checked.athleteIsMinor ? limits.toConfirm.map((ask) => ask.limit) : [];
    const noNumber = limits.notOrdered.some((why) => why.reason === 'no_7_day_number');
    if (changed.length > 0 || pastLimits.length > 0 || toAnswer.length > 0 || (noNumber && !request.withoutSevenDayNumber)) {
      return { kind: 'to_confirm', limitRows, changed, pastLimits, toAnswer, noSevenDayNumber: noNumber };
    }

    const texts = { recommendationText: request.recommendationText, expectedOutcome: request.expectedOutcome };
    const about = { organizationId: org, athleteId };
    const by = { decidedByAccountId: actor.accountId, decidedByRole: role };
    const { recommendation_id: recommendationId } = await createProvisionalRecommendation({ ...about, ...texts, createdByAccountId: actor.accountId, createdByRole: role }, client);
    if (!(await decideOnRecommendation({ ...about, ...by, recommendationId, decision: 'accepted' }, client))) throw new Error('improvement_accept_not_decided');
    const decision = await recordDecision({ ...about, ...by, recommendationId, decisionText: texts.recommendationText, expectedOutcome: texts.expectedOutcome }, client);
    const stored = await writeOutcome(client, actor, stillReaches, {
      draft_id: draftId, athlete_id: athleteId, request_key: requestKey, limit_rows: JSON.stringify(limitRows), outcome: 'accepted', option_kind: option.kind,
      option_lineage: option.lineage, option_version: option.version, option_demand_level: option.demandLevel, option_contact_level: level,
      option_from_full_list: listed === null,
      // Only the answers that were about something: a limit in force, or one this option passes.
      confirmations: JSON.stringify(answers.filter((c) => (c.answer === 'confirmed' ? limits.pastLimits.some((past) => past.limit === c.limit) : limitRows[c.limit] !== 'not_set'))
        .map(({ limit, answer }) => ({ limit, answer }))),
      without_7_day_number: noNumber ? true : null, reason, decision_id: decision.decision_id,
    }, { outcome: 'accepted', option_kind: option.kind });
    return accepted(stored, { drills: (today as OptionToday).standing, limits });
  });
}

const accepted = (row: StoredRow, standing: Extract<AcceptAnswer, { kind: 'accepted' }>['standing']): AcceptAnswer => ({
  kind: 'accepted', created: standing !== null, acceptanceId: row.row_id, draftId: row.draft_id,
  option: {
    kind: row.option_kind as OptionIdentity['kind'], lineage: row.option_lineage as string, version: row.option_version as number, demandLevel: row.option_demand_level,
    contactLevel: row.option_contact_level as ContactStage, fromFullList: row.option_from_full_list as boolean,
  },
  decisionId: row.decision_id, reason: row.reason as AcceptReason | null, acceptedOn: row.decided_on as string, standing,
});
