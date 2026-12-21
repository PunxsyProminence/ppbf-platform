import { writePilotAuditEvent } from './audit';
import { query, withTransaction } from './db';
import {
  appendConversationExchange,
  loadConversationMessages,
  loadHumanReviewExchange,
  listConversations,
  listOwnRememberedFacts,
  requestOwnShadowDataDeletion,
  resolveConversation,
  submitMemoryCorrection,
} from './shadowConversations';

const actor = {
  accountId: 'account-a',
  organizationId: 'org-a',
  athleteId: null,
  role: 'coach' as const,
};

jest.mock('./db', () => ({
  query: jest.fn(),
  withTransaction: jest.fn(),
}));
jest.mock('./audit', () => ({
  writePilotAuditEvent: jest.fn(),
}));

const mockedWriteAudit = jest.mocked(writePilotAuditEvent);

const mockedQuery = query as jest.MockedFunction<typeof query>;
const mockedWithTransaction = withTransaction as jest.MockedFunction<typeof withTransaction>;

describe('SHADOW durable conversation isolation', () => {
  beforeEach(() => {
    mockedQuery.mockReset();
    mockedWithTransaction.mockReset();
    mockedQuery.mockResolvedValue([]);
  });

  it('always scopes session listings by organization and account', async () => {
    await listConversations(actor);
    expect(mockedQuery).toHaveBeenCalledWith(
      expect.stringContaining('where organization_id = $1'),
      ['org-a', 'account-a', 50],
    );
    expect(String(mockedQuery.mock.calls[0][0])).toContain('and account_id = $2');
  });

  it('rejects non-tenant-scoped owners before querying', async () => {
    await expect(listConversations({ ...actor, organizationId: '' })).rejects.toThrow(
      'Forbidden: SHADOW data requires an organization-scoped account',
    );
    expect(mockedQuery).not.toHaveBeenCalled();
  });

  it('rejects a conversation ID that is not owned by the tenant and account', async () => {
    await expect(resolveConversation({
      actor,
      conversationId: '00000000-0000-0000-0000-000000000001',
      sessionType: 'quick_round',
      firstMessage: 'hello',
    })).rejects.toThrow('SHADOW_CONVERSATION_NOT_FOUND');

    expect(mockedQuery).toHaveBeenCalledWith(
      expect.stringContaining('and account_id = $3'),
      ['00000000-0000-0000-0000-000000000001', 'org-a', 'account-a'],
    );
  });

  it('stores an exchange atomically and returns the durable assistant message ID', async () => {
    const clientQuery = jest.fn()
      .mockResolvedValueOnce({ rows: [{ conversation_id: 'conversation-a' }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });
    mockedWithTransaction.mockImplementation(async (callback) => callback({
      query: clientQuery,
    } as never));

    const messageId = await appendConversationExchange({
      actor,
      conversationId: 'conversation-a',
      userMessage: 'How did today go?',
      assistantMessage: 'The available data is incomplete.',
      sessionType: 'quick_round',
      topic: 'training',
      responseState: 'filtered',
    });

    expect(messageId).toMatch(/^[0-9a-f-]{36}$/);
    expect(clientQuery).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('for update'),
      ['conversation-a', 'org-a', 'account-a'],
    );
    expect(clientQuery).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('response_state'),
      expect.arrayContaining([messageId, 'filtered']),
    );
  });

  it('persists only exact citations from the same server-owned bundle and tenant', async () => {
    const bundleId = '00000000-0000-4000-8000-000000000100';
    const evidenceId = '00000000-0000-4000-8000-000000000101';
    const clientQuery = jest.fn()
      .mockResolvedValueOnce({ rows: [{ conversation_id: 'conversation-a' }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ claim_id: 'claim-a' }] })
      .mockResolvedValueOnce({ rows: [{ evidence_id: evidenceId }] });
    mockedWithTransaction.mockImplementation(async (callback) => callback({
      query: clientQuery,
    } as never));

    const messageId = await appendConversationExchange({
      actor,
      conversationId: 'conversation-a',
      userMessage: 'What does approved evidence say?',
      assistantMessage: `Approved evidence supports the claim. [E:${evidenceId}]`,
      sessionType: 'quick_round',
      topic: 'training',
      responseState: 'ok',
      evidence: {
        bundleId,
        availability: 'available',
        citationIds: [evidenceId],
      },
    });

    expect(String(clientQuery.mock.calls[3][0])).toContain('b.organization_id = $2');
    expect(String(clientQuery.mock.calls[3][0])).toContain('b.account_id = $3');
    expect(clientQuery.mock.calls[3][1]).toEqual(expect.arrayContaining([
      'org-a',
      'account-a',
      messageId,
      bundleId,
      'supported',
    ]));
    expect(String(clientQuery.mock.calls[4][0])).toContain('e.bundle_id = $3');
    expect(String(clientQuery.mock.calls[4][0])).toContain('e.organization_id = $4');
    expect(String(clientQuery.mock.calls[4][0])).toContain('e.account_id = $5');
  });

  it('fails the atomic exchange when a citation is not in the exact bundle', async () => {
    const clientQuery = jest.fn()
      .mockResolvedValueOnce({ rows: [{ conversation_id: 'conversation-a' }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ claim_id: 'claim-a' }] })
      .mockResolvedValueOnce({ rows: [] });
    mockedWithTransaction.mockImplementation(async (callback) => callback({
      query: clientQuery,
    } as never));

    await expect(appendConversationExchange({
      actor,
      conversationId: 'conversation-a',
      userMessage: 'Question',
      assistantMessage: 'Claim with forged citation.',
      sessionType: 'quick_round',
      topic: 'training',
      responseState: 'ok',
      evidence: {
        bundleId: '00000000-0000-4000-8000-000000000100',
        availability: 'available',
        citationIds: ['00000000-0000-4000-8000-000000000999'],
      },
    })).rejects.toThrow('SHADOW_EVIDENCE_CITATION_NOT_FOUND');
  });

  it('returns persisted citations only through tenant- and account-scoped joins', async () => {
    mockedQuery
      .mockResolvedValueOnce([{
        conversation_id: 'conversation-a',
        athlete_id: null,
        session_type: 'quick_round',
      }] as never)
      .mockResolvedValueOnce([{
        message_id: '00000000-0000-4000-8000-000000000010',
        role: 'assistant',
        content: 'Supported claim.',
        response_state: 'ok',
        created_at: new Date('2026-07-24T12:00:00.000Z'),
        citations: [{
          evidenceId: '00000000-0000-4000-8000-000000000101',
          token: '[E:00000000-0000-4000-8000-000000000101]',
          sourceTitle: 'Approved source',
          documentName: 'Approved document',
        }],
      }] as never);

    const messages = await loadConversationMessages({
      actor,
      conversationId: 'conversation-a',
    });

    const sql = String(mockedQuery.mock.calls[1][0]);
    expect(sql).toContain('mc.organization_id = m.organization_id');
    expect(sql).toContain('mc.account_id = m.account_id');
    expect(sql).toContain('ei.organization_id = mc.organization_id');
    expect(sql).toContain('ei.account_id = mc.account_id');
    expect(mockedQuery.mock.calls[1][1]).toEqual([
      'org-a',
      'account-a',
      'conversation-a',
      12,
      ['ppbf_owned', 'open_licence'],
    ]);
    expect(messages[0].citations).toEqual([expect.objectContaining({
      sourceTitle: 'Approved source',
    })]);
  });

  // Audit item 11, Jason's ruling A: "Also cites" is not stored, so a reopened
  // answer grades its cited rows again. Its headline is the higher of the
  // stored grade and their best (Overwatch 2026-10-17, "A").
  it('raises a reopened headline stored by the old pick, lists the other grades, and never sends the grading fields', async () => {
    const citation = (id: string, grading: Record<string, unknown>) => ({
      evidenceId: id,
      token: `[E:${id}]`,
      sourceTitle: `Source ${id}`,
      documentName: `Document ${id}`,
      ...grading,
    });
    mockedQuery
      .mockResolvedValueOnce([{ conversation_id: 'conversation-a', athlete_id: null, session_type: 'quick_round' }] as never)
      .mockResolvedValueOnce([{
        message_id: '00000000-0000-4000-8000-000000000011',
        role: 'assistant',
        content: 'Mixed evidence.',
        response_state: 'ok',
        // Stored by the old pick, which could name a weaker citation.
        evidence_tier: 'EMERGING',
        created_at: new Date('2026-07-24T12:00:00.000Z'),
        citations: [
          citation('e1', { evidenceClass: 'VERIFIED EVIDENCE', boxingSpecificity: 'boxing_specific', authorityTier: 3 }),
          citation('e2', { evidenceClass: 'CONTESTED PRACTICE', boxingSpecificity: 'boxing_specific', authorityTier: 1 }),
          citation('e3', { evidenceClass: 'VERIFIED EVIDENCE', boxingSpecificity: 'boxing_specific', authorityTier: 1 }),
          // Not gradeable: no class in its metadata.
          citation('e4', { boxingSpecificity: 'transferred', authorityTier: 5 }),
        ],
      }] as never);

    const [message] = await loadConversationMessages({ actor, conversationId: 'conversation-a' });

    expect(String(mockedQuery.mock.calls[1][0])).toContain("'evidenceClass', c.metadata->>'evidence_class'");
    expect(message.evidenceTier).toBe('PROVEN');
    expect(message.evidenceAlsoCites).toEqual(['EMERGING', 'EXPERIMENTAL']);
    expect(message.evidenceSourceGraded).toBe(true);
    for (const sent of message.citations ?? []) {
      expect(Object.keys(sent).sort()).toEqual(['documentName', 'evidenceId', 'populationApplicability', 'sourceTitle', 'studyPopulation', 'token']);
    }
  });

  it('never shows a reopened headline lower than stored, and leaves a withheld answer at its stored grade', async () => {
    const grading = { evidenceClass: 'VERIFIED EVIDENCE', boxingSpecificity: 'boxing_specific', authorityTier: 3 };
    const message = (id: string, responseState: 'ok' | 'filtered', evidenceTier: string) => ({
      message_id: id,
      role: 'assistant',
      content: 'An answer.',
      response_state: responseState,
      evidence_tier: evidenceTier,
      created_at: new Date('2026-07-24T12:00:00.000Z'),
      citations: [{ evidenceId: `${id}-e`, token: `[E:${id}-e]`, sourceTitle: 'Source', documentName: 'Document', ...grading }],
    });
    mockedQuery
      .mockResolvedValueOnce([{ conversation_id: 'conversation-a', athlete_id: null, session_type: 'quick_round' }] as never)
      // Newest first, as the query orders them.
      .mockResolvedValueOnce([
        // Its source has since been re-tiered down to Emerging.
        message('00000000-0000-4000-8000-000000000021', 'ok', 'PROVEN'),
        message('00000000-0000-4000-8000-000000000022', 'filtered', 'RESEARCH_NEEDED'),
      ] as never);

    const [withheld, retiered] = await loadConversationMessages({ actor, conversationId: 'conversation-a' });

    expect(retiered.evidenceTier).toBe('PROVEN');
    // Today's grade of the same source is not listed under the stored headline.
    expect(retiered.evidenceAlsoCites).toEqual([]);
    expect(withheld.evidenceTier).toBe('RESEARCH_NEEDED');
    expect(withheld.evidenceAlsoCites).toEqual([]);
    // A withheld answer was graded by its state, not by a source.
    expect(withheld.evidenceSourceGraded).toBe(false);
  });

  it('reuses a pending deletion request instead of creating duplicates', async () => {
    mockedQuery.mockResolvedValueOnce([{ request_id: 'request-a' }] as never);
    await expect(requestOwnShadowDataDeletion(actor)).resolves.toBe('request-a');
    expect(mockedQuery).toHaveBeenCalledTimes(1);
  });

  it('requires a replacement value for a memory correction', async () => {
    await expect(submitMemoryCorrection({
      actor,
      factKey: 'stance',
      action: 'replace',
    })).rejects.toThrow('Missing corrected SHADOW memory value');
    expect(mockedQuery).not.toHaveBeenCalled();
  });

  it('fails closed before Board members can access account-level memory', async () => {
    await expect(submitMemoryCorrection({
      actor: { ...actor, role: 'board' },
      factKey: 'stance',
      correctedValue: 'southpaw',
      action: 'replace',
    })).rejects.toThrow('Forbidden: board role cannot access account-level SHADOW memory');
    expect(mockedQuery).not.toHaveBeenCalled();
  });
});

/**
 * MEM-1: a person reads what SHADOW remembers about them, so they can forget
 * or replace it (OVERWATCH GO on #2393, Q2 A: gated exactly like the POST).
 * What is pinned: the read is the caller's own profile row and nobody else's,
 * board is refused before any query, the hand-picked weight never leaves the
 * server, and the support word comes from the observation count.
 */
describe('listOwnRememberedFacts: a person reads their own SHADOW memory', () => {
  beforeEach(() => {
    mockedQuery.mockReset();
    mockedQuery.mockResolvedValue([]);
  });

  it('reads only the caller\'s own profile row, by account and organization', async () => {
    await listOwnRememberedFacts(actor);
    expect(mockedQuery).toHaveBeenCalledTimes(1);
    const [sql, params] = mockedQuery.mock.calls[0];
    expect(String(sql)).toContain('from pilot.shadow_user_profiles');
    expect(String(sql)).toMatch(/where account_id = \$1\s+and organization_id = \$2/);
    expect(params).toEqual(['account-a', 'org-a']);
  });

  it('refuses board before reading anything', async () => {
    await expect(listOwnRememberedFacts({ ...actor, role: 'board' })).rejects.toThrow(
      'Forbidden: board role cannot access account-level SHADOW memory',
    );
    expect(mockedQuery).not.toHaveBeenCalled();
  });

  it('refuses an account with no organization before reading anything', async () => {
    await expect(listOwnRememberedFacts({ ...actor, organizationId: '' })).rejects.toThrow(
      'Forbidden: SHADOW data requires an organization-scoped account',
    );
    expect(mockedQuery).not.toHaveBeenCalled();
  });

  it('returns key, value, support word and dates, and never the weight', async () => {
    mockedQuery.mockResolvedValueOnce([{
      remembered_facts: [
        {
          key: 'engaged_topic_recovery', value: 'true', confidence: 0.8,
          observationCount: 5, firstObservedAt: '2026-11-01T10:00:00.000Z', updatedAt: '2026-11-20T10:00:00.000Z',
        },
        { key: 'asks_follow_up_questions', value: 'true', confidence: 0.7, observationCount: 2, updatedAt: '2026-11-21T10:00:00.000Z' },
        { key: 'prefers_deep_analysis', value: 'true', confidence: 0.75, updatedAt: '2026-08-01T10:00:00.000Z' },
      ],
    }] as never);

    const facts = await listOwnRememberedFacts(actor);

    expect(facts).toEqual([
      {
        key: 'engaged_topic_recovery', value: 'true', support: 'consistent',
        firstObservedAt: '2026-11-01T10:00:00.000Z', updatedAt: '2026-11-20T10:00:00.000Z',
      },
      {
        key: 'asks_follow_up_questions', value: 'true', support: 'repeated',
        firstObservedAt: null, updatedAt: '2026-11-21T10:00:00.000Z',
      },
      {
        // A fact written before counting existed reads as one observation.
        key: 'prefers_deep_analysis', value: 'true', support: 'single observation',
        firstObservedAt: null, updatedAt: '2026-08-01T10:00:00.000Z',
      },
    ]);
    expect(JSON.stringify(facts)).not.toContain('confidence');
    expect(JSON.stringify(facts)).not.toContain('0.8');
  });

  it('answers an empty list when there is no profile row', async () => {
    mockedQuery.mockResolvedValueOnce([] as never);
    await expect(listOwnRememberedFacts(actor)).resolves.toEqual([]);
  });

  it('skips an entry with no usable key and keeps a non-text value as unknown', async () => {
    mockedQuery.mockResolvedValueOnce([{
      remembered_facts: [
        { value: 'true' },
        { key: '   ', value: 'true' },
        { key: 'stance', value: 42, observationCount: 1 },
        'not an object',
      ],
    }] as never);

    await expect(listOwnRememberedFacts(actor)).resolves.toEqual([
      { key: 'stance', value: null, support: 'single observation', firstObservedAt: null, updatedAt: null },
    ]);
  });
});

/**
 * The one exchange behind a human-review ticket (OD-2026-10-07-009 question
 * card 2 item 4, "That one exchange"). What is pinned: the ticket is the only
 * handle, every message read is bounded by the ticket's own organization and
 * conversation, exactly one assistant row and at most one user row are
 * selected, and the audit row goes on the same transaction before the words
 * are returned.
 *
 * MUTATION PROOF (run by hand, 2026-10-08): dropping `and conversation_id = $2`
 * from the assistant read, or `limit 1` / `role = 'user'` from the user read,
 * or widening either to the whole conversation, fails the predicate
 * assertions below. A read that answered with a neighbour would need a
 * statement this test does not permit.
 */
describe('loadHumanReviewExchange: one ticket, one exchange, one audit row', () => {
  const REVIEW_ID = '7b0d2c7e-5c6a-4f8e-9c3d-2a1b4c5d6e7f';
  const CONVERSATION_ID = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
  const ASSISTANT_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const USER_ID = '11111111-2222-4333-8444-555555555555';
  const reader = { accountId: 'admin-1', role: 'organization_admin' as const };

  function clientReturning(rowsBySql: Array<[RegExp, unknown[]]>) {
    const client = {
      query: jest.fn<Promise<{ rows: unknown[]; rowCount: number }>, [string, unknown[]?]>(async (sql) => {
        const hit = rowsBySql.find(([pattern]) => pattern.test(sql));
        return { rows: hit ? hit[1] : [], rowCount: hit ? hit[1].length : 0 };
      }),
    };
    mockedWithTransaction.mockImplementation(async (fn) => fn(client as never));
    return client;
  }

  const ticketRow = (metadata: Record<string, unknown>, conversationId: string | null = CONVERSATION_ID) => ({
    review_id: REVIEW_ID,
    conversation_id: conversationId,
    account_id: 'athlete-9',
    metadata,
  });

  beforeEach(() => {
    mockedQuery.mockReset();
    mockedWithTransaction.mockReset();
    mockedWriteAudit.mockReset();
    mockedWriteAudit.mockResolvedValue(undefined);
  });

  it('returns exactly the flagged answer and the question before it, labelled, and records the read first', async () => {
    const assistantCreated = new Date('2026-08-01T12:00:00.001Z');
    const client = clientReturning([
      [/from pilot\.shadow_human_review_queue/, [ticketRow({ assistantMessageId: ASSISTANT_ID })]],
      [/role = 'assistant'/, [{ message_id: ASSISTANT_ID, content: 'Sit down and tell a coach now.', response_state: 'filtered', created_at: assistantCreated }]],
      [/role = 'user'/, [{ message_id: USER_ID, content: 'my chest hurts when i skip', created_at: new Date('2026-08-01T12:00:00.000Z') }]],
      [/from pilot\.accounts a/, [{ role: 'athlete', dob: '2012-05-04' }]],
    ]);

    const result = await loadHumanReviewExchange({ organizationId: 'org-a', reviewId: REVIEW_ID, reader });

    expect(result).toEqual({
      recorded: true,
      subject: { accountId: 'athlete-9', role: 'athlete', ageBand: 'under_18' },
      userMessage: { messageId: USER_ID, content: 'my chest hurts when i skip', createdAt: '2026-08-01T12:00:00.000Z' },
      assistantMessage: {
        messageId: ASSISTANT_ID,
        content: 'Sit down and tell a coach now.',
        createdAt: '2026-08-01T12:00:00.001Z',
        responseState: 'filtered',
      },
    });

    const statements = client.query.mock.calls.map(([sql, params]) => ({ sql: String(sql), params: params ?? [] }));

    // The ticket is read by its id AND the caller's organization.
    const ticket = statements.find((s) => s.sql.includes('from pilot.shadow_human_review_queue'));
    expect(ticket?.sql).toContain('where review_id = $1 and organization_id = $2');
    expect(ticket?.params).toEqual([REVIEW_ID, 'org-a']);

    // Every read of the message table is bounded by the ticket's conversation
    // and the organization. There are exactly two, and neither is open-ended.
    const messageReads = statements.filter((s) => s.sql.includes('from pilot.shadow_chat_messages'));
    expect(messageReads).toHaveLength(2);
    for (const read of messageReads) {
      expect(read.sql).toMatch(/conversation_id = \$\d/);
      expect(read.sql).toMatch(/organization_id = \$\d/);
    }
    // The assistantCreated Date never reaches a query parameter.
    expect(statements.some((s) => s.params.includes(assistantCreated))).toBe(false);
    const assistant = messageReads.find((s) => s.sql.includes("role = 'assistant'"));
    expect(assistant?.sql).toContain('where message_id = $1');
    expect(assistant?.sql).toContain('and conversation_id = $2');
    expect(assistant?.sql).toContain('and organization_id = $3');
    expect(assistant?.params).toEqual([ASSISTANT_ID, CONVERSATION_ID, 'org-a']);
    const user = messageReads.find((s) => s.sql.includes("role = 'user'"));
    // The cutoff is the assistant row's own created_at, resolved in SQL by
    // the assistant's id within the same conversation and organization --
    // never the millisecond-truncated Date node-postgres handed back.
    expect(user?.sql).toMatch(/u\.created_at <= \(\s*select a\.created_at/);
    expect(user?.sql).toContain('where a.message_id = $3');
    expect(user?.sql).toContain('and a.conversation_id = $1');
    expect(user?.sql).toContain('and a.organization_id = $2');
    expect(user?.sql).not.toContain('<= $');
    expect(user?.sql).toContain('order by u.created_at desc');
    expect(user?.sql).toContain('limit 1');
    expect(user?.params).toEqual([CONVERSATION_ID, 'org-a', ASSISTANT_ID]);

    // The audit row: who read whose exchange, on the transaction's client,
    // and not fanned out to the SHADOW event/telemetry streams.
    expect(mockedWriteAudit).toHaveBeenCalledTimes(1);
    expect(mockedWriteAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        event_type: 'shadow_review_exchange_read',
        actor_account_id: 'admin-1',
        actor_role: 'organization_admin',
        organization_id: 'org-a',
        entity_type: 'shadow_human_review',
        entity_id: REVIEW_ID,
        details: expect.objectContaining({
          subjectAccountId: 'athlete-9',
          subjectAgeBand: 'under_18',
          conversationId: CONVERSATION_ID,
          assistantMessageId: ASSISTANT_ID,
          userMessageId: USER_ID,
        }),
        shadow_mirror: false,
      }),
      client,
    );
    // No pooled (autocommit) query at all: everything rides the transaction.
    expect(mockedQuery).not.toHaveBeenCalled();
  });

  it('a ticket that names no message is "not recorded" and nothing is read or audited', async () => {
    const client = clientReturning([
      [/from pilot\.shadow_human_review_queue/, [ticketRow({ jobId: 'job-1', jobType: 'heavy_bag_session' })]],
    ]);
    await expect(loadHumanReviewExchange({ organizationId: 'org-a', reviewId: REVIEW_ID, reader }))
      .resolves.toEqual({ recorded: false, reason: 'no_message_on_ticket' });
    expect(client.query.mock.calls.some(([sql]) => String(sql).includes('shadow_chat_messages'))).toBe(false);
    expect(mockedWriteAudit).not.toHaveBeenCalled();
  });

  it('a ticket whose conversation is gone is "not recorded", not an error, and not audited', async () => {
    clientReturning([
      [/from pilot\.shadow_human_review_queue/, [ticketRow({ assistantMessageId: ASSISTANT_ID })]],
    ]);
    await expect(loadHumanReviewExchange({ organizationId: 'org-a', reviewId: REVIEW_ID, reader }))
      .resolves.toEqual({ recorded: false, reason: 'messages_not_found' });
    expect(mockedWriteAudit).not.toHaveBeenCalled();
  });

  it('a metadata message id that is not a uuid is not sent to the database', async () => {
    const client = clientReturning([
      [/from pilot\.shadow_human_review_queue/, [ticketRow({ assistantMessageId: "x' or 1=1 --" })]],
    ]);
    await expect(loadHumanReviewExchange({ organizationId: 'org-a', reviewId: REVIEW_ID, reader }))
      .resolves.toEqual({ recorded: false, reason: 'no_message_on_ticket' });
    expect(client.query).toHaveBeenCalledTimes(1);
  });

  it("another organization's ticket is null, and nothing else is read", async () => {
    const client = clientReturning([]);
    await expect(loadHumanReviewExchange({ organizationId: 'org-b', reviewId: REVIEW_ID, reader }))
      .resolves.toBeNull();
    expect(client.query).toHaveBeenCalledTimes(1);
    expect(client.query.mock.calls[0][1]).toEqual([REVIEW_ID, 'org-b']);
    expect(mockedWriteAudit).not.toHaveBeenCalled();
  });

  it('the age band is the age when the message was sent, not at the time of reading', async () => {
    // Born 2008-09-01: 17 when the flagged answer was written (2026-08-01),
    // 18 by the time anyone reads it after 2026-09-01. Still a minor's words.
    clientReturning([
      [/from pilot\.shadow_human_review_queue/, [ticketRow({ assistantMessageId: ASSISTANT_ID })]],
      [/role = 'assistant'/, [{ message_id: ASSISTANT_ID, content: 'answer', response_state: 'ok', created_at: new Date('2026-08-01T12:00:00.000Z') }]],
      [/from pilot\.accounts a/, [{ role: 'athlete', dob: '2008-09-01' }]],
    ]);
    const result = await loadHumanReviewExchange({ organizationId: 'org-a', reviewId: REVIEW_ID, reader });
    expect(result).toMatchObject({ recorded: true, subject: { ageBand: 'under_18' } });
  });

  it('a missing date of birth is reported as missing, never read as adult', async () => {
    clientReturning([
      [/from pilot\.shadow_human_review_queue/, [ticketRow({ assistantMessageId: ASSISTANT_ID })]],
      [/role = 'assistant'/, [{ message_id: ASSISTANT_ID, content: 'answer', response_state: 'ok', created_at: new Date() }]],
      [/from pilot\.accounts a/, [{ role: 'coach', dob: null }]],
    ]);
    const result = await loadHumanReviewExchange({ organizationId: 'org-a', reviewId: REVIEW_ID, reader });
    expect(result).toMatchObject({ recorded: true, subject: { role: 'coach', ageBand: 'age_not_on_record' }, userMessage: null });
  });

  it('refuses a reader with no organization or account', async () => {
    await expect(loadHumanReviewExchange({ organizationId: ' ', reviewId: REVIEW_ID, reader }))
      .rejects.toThrow('organization-scoped');
    await expect(loadHumanReviewExchange({ organizationId: 'org-a', reviewId: REVIEW_ID, reader: { accountId: '', role: 'admin' } }))
      .rejects.toThrow('organization-scoped');
    expect(mockedWithTransaction).not.toHaveBeenCalled();
  });

  it('returns each message\'s own session_type, so a restored answer keeps its own tier (21G-F2)', async () => {
    const row = (id: string, sessionType: string | null) => ({
      message_id: id,
      role: 'assistant',
      content: id,
      response_state: 'ok',
      session_type: sessionType,
      created_at: new Date('2026-12-10T12:00:00.000Z'),
      citations: [],
    });
    mockedQuery
      .mockResolvedValueOnce([{ conversation_id: 'conversation-a', athlete_id: null, session_type: 'heavy_bag' }] as never)
      // Read newest first, as the query orders them; the function reverses.
      .mockResolvedValueOnce([row('heavy', 'heavy_bag'), row('quick', 'quick_round'), row('old', null)] as never);

    const messages = await loadConversationMessages({ actor, conversationId: 'conversation-a' });

    const sql = String(mockedQuery.mock.calls[1][0]).replace(/\s+/g, ' ');
    expect(sql).toContain('m.session_type,');
    expect(sql).toContain('m.handoff, m.session_type, m.created_at');
    expect(messages.map((m) => [m.messageId, m.sessionType])).toEqual([
      ['old', null], ['quick', 'quick_round'], ['heavy', 'heavy_bag'],
    ]);
  });
});
