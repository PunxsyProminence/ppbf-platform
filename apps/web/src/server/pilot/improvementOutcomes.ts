/**
 * The outcome of a list of options (docs/current/SHADOW_IMPROVE_DESIGN.md 7.2, "Accept, once"; slice 13 of section 10;
 * App Overwatch's GO 8299785007 and 8299864730 on #3005): one row of pilot.improvement_drafts that names the draft, and
 * is never edited. Here, closing a list without accepting an option; accepting one comes next.
 * NOTHING IN THE APP CALLS IT YET: the routes are their own pull request (13d).
 *
 * WHO. The gate of the draft's own read (improvementDrafts.ts reaches), on the athlete stored on the draft, and its one
 * answer for a list that is not there and one that is not the reader's. It is asked before the transaction, and inside it
 * after everything this may have waited for: the draft's lock, then the insert, which can wait for the request key and for
 * the account of whoever closes. A seat or an athlete that goes in between gets the same answer, and nothing is written.
 *
 * THE LOCK. The draft's first row, FOR UPDATE, for at most 2 seconds; then what is stored is read, in a later statement.
 * So two outcomes for one draft come one after the other, and the second sees the first. When the database ends one, for
 * the time limit or a deadlock, nothing of it is written and the person is told to try again. The final purge wants the
 * drafts only of an athlete already marked deleted, and the table refuses that athlete without waiting, so the two do not
 * deadlock over an athlete. One may wait for the other, and when the purge is done no list or outcome names the athlete.
 *
 * WHAT IS STORED. Which of the two ways it was closed, who closed it, when, and the request's key. No words and no
 * limit: closing checks none. One audit row names the draft and the way, never the athlete, a limit or the key: a kept
 * audit row that named one would lead from a purged draft back to a child.
 */
import type { PoolClient } from 'pg';

import type { ActorIdentity } from './access';
import { writePilotAuditEvent } from './audit';
import type { PilotRole } from './contracts';
import { queryOne, readOnClient, withTransaction } from './db';
import { ConflictError, ValidationError } from './errors';
import { assertRequestKey, hidden, keyReused, reaches, UUID } from './improvementDrafts';

/** None of the options, or other work the coach picked by hand. */
export const CLOSED_AS = ['none', 'something_else'] as const;
export type ClosedAs = (typeof CLOSED_AS)[number];

export interface CloseDraftRequest {
  draftId: string;
  requestKey: string;
  closedAs: ClosedAs;
}

export interface ClosedDraft {
  /** False when this request had already closed it: nothing was written. */
  created: boolean;
  outcomeId: string;
  draftId: string;
  closedAs: ClosedAs;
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
  decided_on: string | null;
}
const STORED = `row_id::text as row_id, draft_id::text as draft_id, athlete_id, row_kind, request_key, outcome, closed_as,
  to_char(decided_on, 'YYYY-MM-DD') as decided_on`;
// This draft's outcome, and the row this key was used for: none, one or two rows.
const STORED_FOR = `select ${STORED} from pilot.improvement_drafts
  where organization_id = $1 and ((draft_id = $2::uuid and row_kind = 'outcome') or request_key = $3)`;

/** Refuses a field nobody reads, so a caller never believes one was kept. */
function onlyThese(request: object, fields: readonly string[]): void {
  if (Object.keys(request).some((field) => !fields.includes(field))) {
    throw new ValidationError('This request has a field that is not used here.', 'IMPROVEMENT_OUTCOME_UNKNOWN_FIELD');
  }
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
const tryAgain = () => new ConflictError('Something else was being saved at the same moment. Nothing was saved. Try again.', 'IMPROVEMENT_DRAFT_TRY_AGAIN');

/** What the database ended or refused, in the words a person is given; anything else is a fault. */
function asAnswer(error: unknown): unknown {
  const { code, constraint } = (error ?? {}) as { code?: unknown; constraint?: unknown };
  if (code === '40P01' || code === '55P03' || code === '40001') return tryAgain();
  // The athlete was deleted, or this person's seat ended, after access was last asked.
  if (constraint === 'pilot_improvement_drafts_live_athlete' || constraint === 'pilot_improvement_drafts_maker_of_this_gym') return hidden();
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
  onlyThese(request, ['draftId', 'requestKey', 'closedAs']);
  const { requestKey, closedAs } = request;
  assertRequestKey(requestKey);
  if (!CLOSED_AS.includes(closedAs)) throw new ValidationError('Say how the list was closed: none, or something else.', 'IMPROVEMENT_DRAFT_CLOSED_AS');
  if (typeof request.draftId !== 'string' || !UUID.test(request.draftId)) throw hidden();
  const draftId = request.draftId.toLowerCase();
  return once(
    actor, draftId, requestKey, (stored) => (stored.closed_as === closedAs ? closedDraft(stored, false) : null),
    async (client, athleteId, stillReaches) => closedDraft(await writeOutcome(
      client, actor, stillReaches, { draft_id: draftId, athlete_id: athleteId, request_key: requestKey, outcome: 'closed', closed_as: closedAs },
      { outcome: 'closed', closed_as: closedAs },
    ), true),
  );
}

const closedDraft = (row: StoredRow, created: boolean): ClosedDraft => ({
  created, outcomeId: row.row_id, draftId: row.draft_id, closedAs: row.closed_as as ClosedAs, closedOn: row.decided_on as string,
});
