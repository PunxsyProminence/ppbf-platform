/**
 * The outcome of a list of options (docs/current/SHADOW_IMPROVE_DESIGN.md 7.2, "Accept, once"; slice 13 of section 10;
 * App Overwatch's GO 8299785007 and 8299864730 on #3005): one row of pilot.improvement_drafts that names the draft, and
 * is never edited. Here, closing a list without accepting an option; accepting one comes next.
 * NOTHING IN THE APP CALLS IT YET: the routes are their own pull request (13d).
 *
 * WHO. The gate of the draft's own read (improvementDrafts.ts reaches), on the athlete stored on the draft, and its one
 * answer for a list that is not there and one that is not the reader's. It is asked before the transaction, and again
 * inside it after each wait. A seat or an athlete that goes after that is refused by the table, and that refusal is the
 * same one answer.
 *
 * THE LOCK. The draft's first row, FOR UPDATE, for at most 2 seconds; then what is stored is read, in a later statement.
 * So two outcomes for one draft come one after the other, and the second sees the first. A close the database ends, for
 * the time limit or a deadlock, has written nothing, and the person is told to try again. The final purge takes the
 * athlete, then the draft. It takes only an athlete already marked deleted, whom the table's own check refuses without
 * waiting, so a close and a purge never wait for each other: whichever is first, the purge leaves no row with the id.
 *
 * WHAT IS STORED. Which of the two ways it was closed, who closed it, when, and the request's key. No words and no
 * limit: closing checks none. One audit row names the draft and the way, never the athlete, a limit or the key: a kept
 * audit row that named one would lead from a purged draft back to a child.
 */
import type { PoolClient } from 'pg';

import type { ActorIdentity } from './access';
import { writePilotAuditEvent } from './audit';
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

const tryAgain = () => new ConflictError('This list was being changed by someone else. Nothing was saved. Try again.', 'IMPROVEMENT_DRAFT_TRY_AGAIN');

/** What the database ended or refused, in the words a person is given; anything else is a fault. */
function asAnswer(error: unknown): unknown {
  const { code, constraint } = (error ?? {}) as { code?: unknown; constraint?: unknown };
  if (code === '40P01' || code === '55P03' || code === '40001') return tryAgain();
  // The athlete was deleted, or this person's seat ended, after access was last asked.
  if (constraint === 'pilot_improvement_drafts_live_athlete' || constraint === 'pilot_improvement_drafts_maker_of_this_gym') return hidden();
  return error;
}

/** Closes a list without accepting an option. The same request again returns the first result and writes nothing. */
export async function closeImprovementDraft(actor: ActorIdentity, request: CloseDraftRequest): Promise<ClosedDraft> {
  onlyThese(request, ['draftId', 'requestKey', 'closedAs']);
  const { requestKey, closedAs } = request;
  assertRequestKey(requestKey);
  if (!CLOSED_AS.includes(closedAs)) throw new ValidationError('Say how the list was closed: none, or something else.', 'IMPROVEMENT_DRAFT_CLOSED_AS');
  if (typeof request.draftId !== 'string' || !UUID.test(request.draftId)) throw hidden();
  const draftId = request.draftId.toLowerCase();
  const { organizationId, accountId } = actor;
  const draft = await queryOne<{ athlete_id: string }>(
    `select athlete_id from pilot.improvement_drafts where organization_id = $1 and row_id = $2::uuid and row_kind = 'asked'`, [organizationId, draftId],
  );
  if (!draft || !(await reaches(actor, draft.athlete_id))) throw hidden();

  try {
    return await withTransaction(async (client) => {
      const stored = async () => (await client.query<StoredRow>(STORED_FOR, [organizationId, draftId, requestKey])).rows;
      // Asked again after each wait, before anything stored is named (REVIEW 8299813540, point 5).
      const stillReaches = async () => {
        const role = await readOnClient(client, () => reaches(actor, draft.athlete_id));
        if (!role) throw hidden();
        return role;
      };
      if (!(await lockDraft(client, organizationId, draftId, draft.athlete_id))) throw hidden();
      const role = await stillReaches();
      const before = await stored();
      if (before.length > 0) return readOnClient(client, () => answerFrom(actor, before, draftId, requestKey, closedAs));
      // Another draft's request may be taking this key now: this waits for it, and then writes nothing.
      const inserted = (await client.query<StoredRow>(
        `insert into pilot.improvement_drafts
           (organization_id, draft_id, row_kind, athlete_id, created_by_account_id, request_key, outcome, closed_as)
         values ($1, $2::uuid, 'outcome', $3, $4, $5, 'closed', $6)
         on conflict (organization_id, request_key) where request_key is not null do nothing
         returning ${STORED}`,
        [organizationId, draftId, draft.athlete_id, accountId, requestKey, closedAs],
      )).rows[0];
      if (!inserted) {
        await stillReaches();
        const after = await stored();
        return readOnClient(client, () => answerFrom(actor, after, draftId, requestKey, closedAs));
      }
      await writePilotAuditEvent({
        event_type: 'update', actor_account_id: accountId, actor_role: role, organization_id: organizationId,
        entity_type: 'improvement_draft', entity_id: draftId, details: { outcome: 'closed', closed_as: closedAs },
      }, client);
      return closedDraft(inserted, true);
    });
  } catch (error) {
    throw asAnswer(error);
  }
}

/** What is stored already answers: the first result for the same request, a conflict that names it for any other. */
async function answerFrom(actor: ActorIdentity, stored: StoredRow[], draftId: string, requestKey: string, closedAs: ClosedAs): Promise<ClosedDraft> {
  const outcome = stored.find((row) => row.row_kind === 'outcome' && row.draft_id === draftId);
  if (outcome && outcome.request_key === requestKey && outcome.closed_as === closedAs) return closedDraft(outcome, false);
  if (outcome) throw alreadyAnswered(outcome);
  // The key is another list's. Gone again, if that list was purged in between: the same request can then be sent again.
  throw stored[0] ? await keyReused(actor, stored[0]) : tryAgain();
}

const closedDraft = (row: StoredRow, created: boolean): ClosedDraft => ({
  created, outcomeId: row.row_id, draftId: row.draft_id, closedAs: row.closed_as as ClosedAs, closedOn: row.decided_on as string,
});
