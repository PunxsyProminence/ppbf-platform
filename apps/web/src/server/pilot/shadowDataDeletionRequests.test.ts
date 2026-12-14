import { query, withTransaction } from './db';
import { clearMemberConversations } from './shadowConversationDeidentify';
import {
  completeShadowDataDeletionRequest,
  denyShadowDataDeletionRequest,
  getOwnShadowDataDeletionRequest,
  listShadowDataDeletionRequests,
} from './shadowConversations';

/**
 * A deletion request becomes something that happens.
 *
 * pilot.shadow_data_deletion_requests has been written since the SHADOW
 * runtime slice and read by exactly one query in this repository: its own
 * writer's idempotency check. The route that files a request answers
 * `fulfillment: 'manual_review_required'` -- a review nothing surfaced to
 * anyone who could perform it.
 *
 * These cases are about the ways a review queue is worse than no queue. It can
 * mark a request done without deleting anything, which launders inaction into
 * a green tick on a child's data request. It can let two admins each report a
 * deletion when only one happened. It can leak one gym's requests to another.
 * Or it can quietly claim to have erased more than it did.
 *
 * What clearing a chat does to its rows is proved on real Postgres in
 * shadowConversationDeletion.pg.test.ts; here the clearing step is a stub, and
 * these cases pin what reaches it and in what order.
 */

jest.mock('./db', () => ({ query: jest.fn(), withTransaction: jest.fn() }));
jest.mock('./shadowConversationDeidentify', () => ({ clearMemberConversations: jest.fn() }));
jest.mock('./access', () => ({
  assertActorCanAccessAthlete: jest.fn(),
  isOrganizationAdminRole: (role: string) => role === 'organization_admin' || role === 'admin',
}));

const mockQuery = query as jest.MockedFunction<typeof query>;
const mockWithTransaction = withTransaction as jest.MockedFunction<typeof withTransaction>;
const mockClear = jest.mocked(clearMemberConversations);

const admin = {
  accountId: 'admin-1',
  organizationId: 'org-a',
  athleteId: null,
  role: 'organization_admin' as const,
};
const coach = { ...admin, accountId: 'coach-1', role: 'coach' as const };

/** SQL a transaction ran, in order, with its parameters. */
let transactionCalls: Array<{ sql: string; params: readonly unknown[] }>;

/**
 * Runs the real transaction body against a fake client that answers on the SQL
 * it is given.
 *
 * A mock that resolved whatever the test handed it would assert its own
 * fixture and pass just as happily against a body that never ran the delete --
 * which is the defect this file exists to hold closed.
 */
function installTransaction(answers: {
  claimedAccountId?: string | null;
  ownedConversationIds?: readonly string[];
  cleared?: number;
  held?: number;
  /** Rows whose typed correction text the completion clears. */
  typedCleared?: number;
}): void {
  mockClear.mockResolvedValue({ cleared: answers.cleared ?? 0, held: answers.held ?? 0 });
  transactionCalls = [];
  mockWithTransaction.mockImplementation((async (fn: (client: unknown) => Promise<unknown>) => {
    const client = {
      query: async (sql: string, params: readonly unknown[]) => {
        transactionCalls.push({ sql, params });
        if (sql.includes('update pilot.shadow_data_deletion_requests')) {
          return {
            rows: answers.claimedAccountId
              ? [{ account_id: answers.claimedAccountId }]
              : [],
          };
        }
        if (sql.includes('from pilot.shadow_chat_sessions')) {
          return {
            rows: (answers.ownedConversationIds ?? []).map((id) => ({ conversation_id: id })),
          };
        }
        if (sql.includes('update pilot.shadow_chat_memory_corrections')) {
          return { rows: [], rowCount: answers.typedCleared ?? 0 };
        }
        if (sql.includes('insert into pilot.audit_events')) {
          return { rows: [], rowCount: 1 };
        }
        throw new Error(`Unexpected transaction query: ${sql}`);
      },
    };
    return fn(client);
  }) as unknown as typeof withTransaction);
}

beforeEach(() => {
  jest.clearAllMocks();
  mockQuery.mockResolvedValue([] as never);
});

describe('only an organization admin works the queue', () => {
  it.each(['coach', 'parent', 'athlete', 'board'])('refuses %s before reading anything', async (role) => {
    const actor = { ...coach, role: role as typeof coach.role };

    await expect(listShadowDataDeletionRequests(actor)).rejects.toThrow(
      'Forbidden: SHADOW deletion requests are organization admin only',
    );
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('refuses a completion from a coach without touching the transaction', async () => {
    installTransaction({ claimedAccountId: 'acct-child' });

    await expect(completeShadowDataDeletionRequest(coach, 'req-1')).rejects.toThrow('Forbidden');
    expect(mockWithTransaction).not.toHaveBeenCalled();
  });

  it('refuses an actor with no tenant, admin role or not', async () => {
    await expect(listShadowDataDeletionRequests({ ...admin, organizationId: '' })).rejects.toThrow(
      'Forbidden: SHADOW data requires an organization-scoped account',
    );
  });
});

describe('the queue', () => {
  it('reads only this organization and counts what each request would clear', async () => {
    mockQuery.mockResolvedValue([] as never);

    await listShadowDataDeletionRequests(admin);

    const [sql, params] = mockQuery.mock.calls[0];
    expect(String(sql)).toContain('where r.organization_id = $1');
    expect(params).toEqual(['org-a', null, 201]);
    // Counted per row at read time, not stored. The number an admin acts on
    // changes while a request sits -- the person can delete conversations
    // themselves, and can start new ones.
    expect(String(sql)).toContain('count(*)::int');
    // Every chat still under the account counts, the ones the member already
    // deleted included (completing clears those too); a flagged one counts
    // as held, apart.
    expect(String(sql)).not.toContain('s.deleted_at is null');
    expect(String(sql)).toContain('as conversations_pending');
    expect(String(sql)).toContain('as conversations_held');
    expect(String(sql)).toContain('pilot.shadow_human_review_queue');
  });

  it('passes a status filter through as a parameter rather than into the SQL', async () => {
    await listShadowDataDeletionRequests(admin, 'pending');

    const [sql, params] = mockQuery.mock.calls[0];
    expect(params).toEqual(['org-a', 'pending', 201]);
    expect(String(sql)).not.toContain("= 'pending'");
  });

  it('maps timestamps out as strings and keeps an unhandled request unstamped', async () => {
    mockQuery.mockResolvedValue([{
      request_id: 'req-1',
      account_id: 'acct-child',
      status: 'pending',
      requested_at: new Date('2026-08-20T10:00:00.000Z'),
      completed_at: null,
      processed_by: null,
      conversations_pending: 11,
      conversations_held: 1,
      part: 0,
    }] as never);

    const { items: [item] } = await listShadowDataDeletionRequests(admin);

    expect(item.requestedAt).toBe('2026-08-20T10:00:00.000Z');
    // Null stays null. A completed_at defaulted to "now" would make every open
    // request look handled the moment an admin loaded the page.
    expect(item.completedAt).toBeNull();
    expect(item.processedBy).toBeNull();
    expect(item.conversationsPending).toBe(11);
    expect(item.conversationsHeld).toBe(1);
  });
});

describe('completing a request deletes, and then records that it deleted', () => {
  it('clears the requester\'s conversations and reports how many were cleared and how many held', async () => {
    installTransaction({ claimedAccountId: 'acct-child', ownedConversationIds: ['c1', 'c2', 'c3', 'c4'], cleared: 3, held: 1 });

    const outcome = await completeShadowDataDeletionRequest(admin, 'req-1');

    expect(outcome).toEqual({
      requestId: 'req-1',
      status: 'completed',
      conversationsCleared: 3,
      conversationsHeld: 1,
      correctionTextsCleared: 0,
    });
  });

  it('actually runs the clearing rather than only marking the row', async () => {
    // THE CASE THIS FILE EXISTS FOR. An admin marking a row 'completed' with
    // nothing deleted is worse than the dead letter it replaces: a dead letter
    // does not claim to have been answered.
    installTransaction({ claimedAccountId: 'acct-child', ownedConversationIds: ['c1', 'c2'], cleared: 2 });

    await completeShadowDataDeletionRequest(admin, 'req-1');

    // Scoped to the account the CLAIMED ROW named, in the admin's gym, never
    // to anything the caller passed in. A request id is the only thing this
    // route accepts.
    const owned = transactionCalls.find((call) => call.sql.includes('from pilot.shadow_chat_sessions'));
    expect(owned?.params).toEqual(['org-a', 'acct-child']);
    expect(mockClear).toHaveBeenCalledTimes(1);
    expect(mockClear.mock.calls[0][1]).toEqual({
      organizationId: 'org-a',
      accountId: 'acct-child',
      conversationIds: ['c1', 'c2'],
    });
  });

  it('hands over every chat on the account, the ones the member already deleted included', async () => {
    // A delete used to only hide a chat. Completing the request is what
    // clears the ones hidden that way too.
    installTransaction({ claimedAccountId: 'acct-child', ownedConversationIds: [] });

    await completeShadowDataDeletionRequest(admin, 'req-1');

    const owned = transactionCalls.find((call) => call.sql.includes('from pilot.shadow_chat_sessions'));
    expect(owned?.sql).not.toContain('deleted_at');
  });

  it('claims the row in the UPDATE itself, so two admins cannot both clear it', async () => {
    installTransaction({ claimedAccountId: 'acct-child', ownedConversationIds: ['c1'], cleared: 1 });

    await completeShadowDataDeletionRequest(admin, 'req-1');

    const claim = transactionCalls[0];
    expect(claim.sql).toContain('update pilot.shadow_data_deletion_requests');
    // A read-then-write would let both admins pass a check and both clear, and
    // the second would report a deletion that did not happen.
    expect(claim.sql).toContain("status in ('pending', 'approved')");
    expect(claim.sql).toContain('returning account_id');
    expect(claim.params).toEqual(['req-1', 'org-a', 'admin-1']);
  });

  it('refuses a request another admin already handled', async () => {
    installTransaction({ claimedAccountId: null });

    await expect(completeShadowDataDeletionRequest(admin, 'req-1')).rejects.toThrow(
      'SHADOW_DELETION_REQUEST_NOT_ACTIONABLE',
    );
    // Nothing was cleared. A no-op claim that went on to delete anyway would
    // erase a person's history off a request that was already denied.
    expect(transactionCalls.some((call) => call.sql.includes('pilot.shadow_chat_sessions'))).toBe(false);
    expect(mockClear).not.toHaveBeenCalled();
  });

  it('reports zero cleared as zero rather than as a failure', async () => {
    // A person who deleted everything themselves before the admin got to it
    // has had their request honoured. Zero is a real answer.
    installTransaction({ claimedAccountId: 'acct-child', ownedConversationIds: [] });

    const outcome = await completeShadowDataDeletionRequest(admin, 'req-1');

    expect(outcome.conversationsCleared).toBe(0);
    expect(outcome.conversationsHeld).toBe(0);
    expect(outcome.status).toBe('completed');
  });

  /* LANE FIX-PRIV ITEM 5, Q4 A (Jason, "q4 A"; OVERWATCH comment 7449066210
     on #2458). What a person typed into a memory "replace" is their own
     words, and a request to clear their SHADOW history clears it. The
     correction record stays -- key, action, status and dates -- because it is
     what keeps a forgotten fact from being learned again (ruling D1,
     shadowUserProfile.ts). */
  it('clears the text the person typed into their memory corrections, and says how many', async () => {
    installTransaction({ claimedAccountId: 'acct-child', ownedConversationIds: ['c1'], cleared: 1, typedCleared: 2 });

    const outcome = await completeShadowDataDeletionRequest(admin, 'req-1');

    expect(outcome.correctionTextsCleared).toBe(2);
    const typed = transactionCalls.filter((call) => call.sql.includes('shadow_chat_memory_corrections'));
    expect(typed).toHaveLength(1);
    expect(typed[0].sql).toMatch(/update pilot\.shadow_chat_memory_corrections\s+set corrected_value = null\s/);
    expect(typed[0].sql).toContain('corrected_value is not null');
    // Scoped to the account the CLAIMED ROW named, in the admin's own gym.
    // The whole WHERE: no status or action filter, so a correction written
    // 'pending' before CL-C10 loses its typed text too.
    const where = typed[0].sql.match(/where ([\s\S]*)$/)?.[1].replace(/\s+/g, ' ').trim();
    expect(where).toBe('organization_id = $1 and account_id = $2 and corrected_value is not null');
    expect(typed[0].params).toEqual(['org-a', 'acct-child']);
  });

  it('keeps the correction record: nothing is deleted, and only the typed text is written', async () => {
    installTransaction({ claimedAccountId: 'acct-child', ownedConversationIds: [], typedCleared: 1 });

    await completeShadowDataDeletionRequest(admin, 'req-1');

    const typed = transactionCalls.find((call) => call.sql.includes('shadow_chat_memory_corrections'));
    expect(typed?.sql).not.toMatch(/delete\s+from/i);
    // Only corrected_value is set: key, action, status, reviewer and dates stay.
    const assignments = typed?.sql.match(/set ([\s\S]*?)\swhere/)?.[1] ?? '';
    expect(assignments.trim()).toBe('corrected_value = null');
  });

  it('clears the typed text in the same transaction as the claim, after it', async () => {
    installTransaction({ claimedAccountId: 'acct-child', ownedConversationIds: ['c1'], cleared: 1 });

    await completeShadowDataDeletionRequest(admin, 'req-1');

    const claimAt = transactionCalls.findIndex((call) => call.sql.includes('update pilot.shadow_data_deletion_requests'));
    const typedAt = transactionCalls.findIndex((call) => call.sql.includes('shadow_chat_memory_corrections'));
    expect(claimAt).toBe(0);
    expect(typedAt).toBeGreaterThan(claimAt);
  });

  it('touches no correction when the request is not open', async () => {
    installTransaction({ claimedAccountId: null, typedCleared: 5 });

    await expect(completeShadowDataDeletionRequest(admin, 'req-1')).rejects.toThrow(
      'SHADOW_DELETION_REQUEST_NOT_ACTIONABLE',
    );
    expect(transactionCalls.some((call) => call.sql.includes('shadow_chat_memory_corrections'))).toBe(false);
  });

  it('reports zero typed texts cleared as zero', async () => {
    installTransaction({ claimedAccountId: 'acct-child', ownedConversationIds: [] });

    const outcome = await completeShadowDataDeletionRequest(admin, 'req-1');

    expect(outcome.correctionTextsCleared).toBe(0);
  });
});

describe('denying a request', () => {
  it('records who denied it and when, and clears nothing', async () => {
    installTransaction({ claimedAccountId: 'acct-child' });

    const outcome = await denyShadowDataDeletionRequest(admin, 'req-1');

    expect(outcome).toEqual({
      requestId: 'req-1', status: 'denied', conversationsCleared: 0, conversationsHeld: 0, correctionTextsCleared: 0,
    });
    const { sql, params } = transactionCalls[0];
    // "Nobody ever looked at it" and "an admin considered it and said no" are
    // different facts about a child's data request. processed_by is what keeps
    // the second from decaying into the first.
    expect(String(sql)).toContain('processed_by = $3');
    expect(String(sql)).toContain('completed_at = now()');
    expect(params).toEqual(['req-1', 'org-a', 'admin-1']);
  });

  it('refuses a request that is not open, and writes no audit row', async () => {
    installTransaction({ claimedAccountId: null });

    await expect(denyShadowDataDeletionRequest(admin, 'req-1')).rejects.toThrow(
      'SHADOW_DELETION_REQUEST_NOT_ACTIONABLE',
    );
    expect(transactionCalls.some((call) => call.sql.includes('audit_events'))).toBe(false);
  });

  it('cannot reach another organization\'s request', async () => {
    installTransaction({ claimedAccountId: null });

    await denyShadowDataDeletionRequest(admin, 'req-1').catch(() => undefined);

    expect(transactionCalls[0].sql).toContain('organization_id = $2');
  });
});

// COMPREG-1 item 8: the decision and its audit row are saved together or not
// at all, so the audit row is written on the decision's own transaction.
describe('the audit row is written in the decision\'s transaction', () => {
  const auditCall = () => transactionCalls.find((call) => call.sql.includes('insert into pilot.audit_events'));

  it('a completion writes its counts, and never a conversation id, last in its transaction', async () => {
    installTransaction({ claimedAccountId: 'acct-child', ownedConversationIds: ['conv-1', 'conv-2'], cleared: 2, held: 1, typedCleared: 3 });

    await completeShadowDataDeletionRequest(admin, 'req-1');

    const audit = auditCall();
    expect(audit).toBeDefined();
    expect(transactionCalls[transactionCalls.length - 1]).toBe(audit);
    expect(audit?.params.slice(0, 6)).toEqual(['update', 'admin-1', 'organization_admin', 'org-a', 'shadow_data_deletion_request', 'req-1']);
    expect(JSON.parse(String(audit?.params[6]))).toEqual({
      action: 'complete', conversations_cleared: 2, conversations_held: 1, correction_texts_cleared: 3,
    });
    expect(String(audit?.params[6])).not.toContain('conv-');
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('a denial writes its row after the claim, in the same transaction', async () => {
    installTransaction({ claimedAccountId: 'acct-child' });

    await denyShadowDataDeletionRequest(admin, 'req-1');

    expect(transactionCalls.map((call) => (call.sql.includes('audit_events') ? 'audit' : 'claim'))).toEqual(['claim', 'audit']);
    expect(JSON.parse(String(auditCall()?.params[6]))).toEqual({
      action: 'deny', conversations_cleared: 0, conversations_held: 0, correction_texts_cleared: 0,
    });
    expect(mockQuery).not.toHaveBeenCalled();
  });
});

describe('what the requester can see about their own request', () => {
  it('reads the caller\'s own row and takes no account id', async () => {
    mockQuery.mockResolvedValue([{
      request_id: 'req-1',
      account_id: 'acct-child',
      status: 'pending',
      requested_at: new Date('2026-08-20T10:00:00.000Z'),
      completed_at: null,
    }] as never);

    const item = await getOwnShadowDataDeletionRequest({
      ...coach,
      accountId: 'acct-child',
    });

    expect(item?.status).toBe('pending');
    expect(mockQuery.mock.calls[0][1]).toEqual(['org-a', 'acct-child']);
    // F-119: the requester's own account id is not sent back to them.
    expect(item).not.toHaveProperty('accountId');
    expect(JSON.stringify(item)).not.toContain('acct-child');
  });

  it('never tells the requester which member of staff handled it', async () => {
    // The fact that a person handled it is theirs to know; which person is not.
    mockQuery.mockResolvedValue([{
      request_id: 'req-1',
      account_id: 'acct-child',
      status: 'completed',
      requested_at: new Date('2026-08-20T10:00:00.000Z'),
      completed_at: new Date('2026-08-21T09:00:00.000Z'),
      processed_by: 'admin-1',
    }] as never);

    const item = await getOwnShadowDataDeletionRequest({ ...coach, accountId: 'acct-child' });

    expect(item?.processedBy).toBeNull();
    expect(item?.status).toBe('completed');
    expect(item?.completedAt).toBe('2026-08-21T09:00:00.000Z');
  });

  it('answers null when there is no request rather than inventing a pending one', async () => {
    mockQuery.mockResolvedValue([] as never);

    expect(await getOwnShadowDataDeletionRequest(coach)).toBeNull();
  });
});
