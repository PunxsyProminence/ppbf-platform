import { writePilotAuditEvent } from './audit';
import { query, withTransaction } from './db';
import {
  appendConversationExchange,
  loadConversationMessages,
  loadHumanReviewExchange,
  listConversations,
  listHumanReviews,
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

describe('listHumanReviews: who a ticket is about, by recorded name and role (U-14)', () => {
  const row = (overrides: Record<string, unknown> = {}) => ({
    review_id: 'r-1', conversation_id: null, category: 'c', severity: 'high',
    summary: 's', status: 'open', metadata: {}, reviewed: false, reviewed_at: null, created_at: '2026-12-01T00:00:00Z',
    question_created_at: null, answer_created_at: null, conversation_created_at: null, job_created_at: null,
    person_account_id: 'acct-person', person_role: 'athlete', person_athlete_name: null, person_athlete_dob: null, person_staff_name: null, person_parent_name: null,
    reviewer_account_id: null, reviewer_role: null, reviewer_athlete_name: null, reviewer_staff_name: null, reviewer_parent_name: null,
    ...overrides,
  });

  beforeEach(() => {
    mockedQuery.mockReset();
  });

  it('reads every name in the ticket organization only, behind the deletion mark, and never the login', async () => {
    mockedQuery.mockResolvedValueOnce([]);
    await listHumanReviews('org-a', 'open');
    const [sql, params] = mockedQuery.mock.calls[0] as [string, unknown[]];
    expect(params[0]).toBe('org-a');
    expect(sql).toContain('where q.organization_id = $1');
    expect(sql).not.toMatch(/login_email/);
    // Each name source is bound to the ticket's own organization.
    expect(sql).toMatch(/rp_ath\.organization_id = rp_acc\.organization_id/);
    // Person: role, athlete name, athlete dob. Reviewer: role, athlete name.
    expect(sql.match(/rp_acc\.organization_id = q\.organization_id/g)).toHaveLength(5);
    // The athlete record names a login only while it is an athlete's (a re-roled login may keep the child's id).
    expect(sql.match(/rp_acc\.role = 'athlete'/g)).toHaveLength(3);
    expect(sql.match(/rp_par\.organization_id = q\.organization_id/g)).toHaveLength(2);
    expect(sql.match(/sdn_ap\.organization_id = q\.organization_id/g)).toHaveLength(2);
    // A deleted person is named by nothing (accountNotDeletedSql), for the person and the reviewer.
    expect(sql.match(/deleted_account\.account_id = q\.account_id/g)).toHaveLength(4);
    expect(sql.match(/deleted_account\.account_id = q\.reviewed_by/g)).toHaveLength(3);
  });

  it('sends an explicit allowlist: no account_id and no reviewed_by, which in this app are logins', async () => {
    mockedQuery.mockResolvedValueOnce([]);
    await listHumanReviews('org-a', 'open');
    const [sql] = mockedQuery.mock.calls[0] as [string, unknown[]];
    // Neither login column is selected as a ticket field; reviewed_by as a yes/no, and both only
    // inside the person columns, for the name helper's own-id rule.
    expect(sql).toMatch(/select q\.review_id, q\.conversation_id, q\.category,/);
    expect(sql).toContain('q.reviewed_by is not null as reviewed');
    expect(sql).toContain('q.account_id as person_account_id');
    expect(sql).toContain('q.reviewed_by as reviewer_account_id');

    // A row that carries them, as those columns or under the ticket's own names, passes none on.
    mockedQuery.mockResolvedValueOnce([
      row({
        account_id: 'login-a@example.test', reviewed_by: 'office-b@example.test', reviewed: true, reviewer_role: 'admin',
        person_account_id: 'login-a@example.test', reviewer_account_id: 'office-b@example.test',
      }),
    ]);
    const [review] = await listHumanReviews('org-a', 'in_review');
    expect(Object.keys(review).sort()).toEqual([
      'account_age_band', 'account_name', 'account_role', 'category', 'conversation_id', 'created_at', 'metadata',
      'review_id', 'reviewed', 'reviewed_at', 'reviewer_name', 'reviewer_role', 'severity', 'status', 'summary',
    ]);
    expect(review.reviewed).toBe(true);
    expect(JSON.stringify(review)).not.toContain('@example.test');
  });

  it('names a person by the athlete record, else the typed staff name, else the parent record, else nothing', async () => {
    mockedQuery.mockResolvedValueOnce([
      row({ review_id: 'athlete', person_athlete_name: ' Sample Athlete ', person_staff_name: 'Sample Staff', person_parent_name: 'Sample Guardian' }),
      row({ review_id: 'staff', person_role: 'coach', person_staff_name: 'Coach Sample Coach', person_parent_name: 'Sample Guardian' }),
      row({ review_id: 'title-only', person_role: 'coach', person_staff_name: 'Coach', person_parent_name: 'Sample Guardian' }),
      // A typed staff name with an "@" in it is not printed here: it reads as not recorded.
      row({ review_id: 'login-shaped', person_role: 'coach', person_staff_name: 'Coach typed.name@example.test' }),
      row({ review_id: 'at-sign-spaced', person_role: 'coach', person_staff_name: 'Sam @ Front Desk' }),
      // A typed name that is the person's own account id names nobody (bareTypedStaffName's own-id rule).
      row({ review_id: 'own-id', person_role: 'coach', person_account_id: 'acct-7f3', person_staff_name: 'acct-7f3' }),
      row({ review_id: 'parent', person_role: 'parent', person_parent_name: 'Sample Guardian' }),
      row({ review_id: 'none', person_role: 'parent', person_parent_name: '   ' }),
      row({ review_id: 'no-role', person_role: null }),
    ]);
    const reviews = await listHumanReviews('org-a', 'open');
    expect(reviews.map((r) => [r.review_id, r.account_name, r.account_role])).toEqual([
      ['athlete', 'Sample Athlete', 'athlete'],
      ['staff', 'Sample Coach', 'coach'],
      ['title-only', 'Sample Guardian', 'coach'],
      ['login-shaped', null, 'coach'],
      ['at-sign-spaced', null, 'coach'],
      ['own-id', null, 'coach'],
      ['parent', 'Sample Guardian', 'parent'],
      ['none', null, 'parent'],
      ['no-role', null, null],
    ]);
    for (const review of reviews) {
      expect(Object.keys(review).filter((key) => /^person_|_(athlete|staff|parent)_name$|_dob$/.test(key))).toEqual([]);
    }
  });

  it('finds the answer the ticket names as the exchange read does: its uuid-shaped metadata id, its conversation, its organization', async () => {
    mockedQuery.mockResolvedValueOnce([]);
    await listHumanReviews('org-a', 'open');
    const [sql, params] = mockedQuery.mock.calls[0] as [string, unknown[]];
    expect(sql).toMatch(/ans\.message_id = case when q\.metadata->>'assistantMessageId' ~\* \$5\s+then \(q\.metadata->>'assistantMessageId'\)::uuid end/);
    expect(sql).toMatch(/ans\.conversation_id = q\.conversation_id/);
    expect(sql).toMatch(/ans\.organization_id = q\.organization_id/);
    expect(sql).toMatch(/ans\.role = 'assistant'/);
    // Its question: the latest 'user' row of the same conversation and organization at or before
    // the answer, compared in SQL against the answer's own time.
    expect(sql).toMatch(/\(select max\(qu\.created_at\)\s+from pilot\.shadow_chat_messages qu/);
    expect(sql).toMatch(/qu\.conversation_id = q\.conversation_id/);
    expect(sql).toMatch(/qu\.organization_id = q\.organization_id/);
    expect(sql).toMatch(/qu\.role = 'user'/);
    expect(sql).toMatch(/qu\.created_at <= \(select ans\.created_at\s+from pilot\.shadow_chat_messages ans\s+where ans\.message_id = case when/);
    expect(sql).toMatch(/\) as question_created_at/);
    // The background job the ticket names: its uuid-shaped metadata id, the ticket's own
    // organization and account.
    expect(sql).toMatch(/j\.job_id = case when q\.metadata->>'jobId' ~\* \$5\s+then \(q\.metadata->>'jobId'\)::uuid end/);
    expect(sql).toMatch(/j\.organization_id = q\.organization_id/);
    expect(sql).toMatch(/j\.account_id = q\.account_id\) as job_created_at/);
    // The same shape loadHumanReviewExchange checks before it reads (UUID_SHAPE), matched case-insensitively.
    expect(params[4]).toBe('^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$');
  });

  it("reads the age band at the named answer's question (else the conversation's start, else the answer), or the named job's start (else, its row gone, the conversation's start) when earlier, then a minute earlier, as the exchange panel does, so the night before an 18th birthday stays a minor's", async () => {
    // 18 on 2026-06-01 in the gym's zone (America/New_York, EDT, UTC-4): the answer is at 23:59 on
    // 31 May, the ticket written two minutes later, at 00:01 on the birthday. The exchange panel
    // reads the answer's time (loadHumanReviewExchange); so must the list.
    mockedQuery.mockResolvedValueOnce([
      row({
        review_id: 'edge',
        person_athlete_name: 'Sample Athlete',
        person_athlete_dob: '2008-06-01',
        conversation_created_at: new Date('2026-06-01T03:58:00Z'),
        answer_created_at: new Date('2026-06-01T03:59:00Z'),
        created_at: new Date('2026-06-01T04:01:00Z'),
      }),
      // Background Heavy Bag: the question at 23:59, the job's answer stored after midnight. The
      // band is read at the question's time.
      row({
        review_id: 'delayed-answer',
        person_athlete_name: 'Sample Athlete',
        person_athlete_dob: '2008-06-01',
        question_created_at: new Date('2026-06-01T03:59:00Z'),
        conversation_created_at: new Date('2026-06-01T03:58:00Z'),
        answer_created_at: new Date('2026-06-01T04:01:00Z'),
        created_at: new Date('2026-06-01T04:02:00Z'),
      }),
      // An answer stored with no question row: the conversation's start, not the answer's time.
      row({
        review_id: 'answer-no-question',
        person_athlete_name: 'Sample Athlete',
        person_athlete_dob: '2008-06-01',
        answer_created_at: new Date('2026-06-01T04:01:00Z'),
        conversation_created_at: new Date('2026-05-31T20:00:00Z'),
        created_at: new Date('2026-06-01T04:02:00Z'),
      }),
      // Every reading is a minute earlier: words within a minute after the birthday stay a
      // minor's, and words just past that minute read adult.
      row({
        review_id: 'question-within-the-minute',
        person_athlete_name: 'Sample Athlete',
        person_athlete_dob: '2008-06-01',
        question_created_at: new Date('2026-06-01T04:00:59.999Z'),
        conversation_created_at: new Date('2026-06-01T04:00:30Z'),
        answer_created_at: new Date('2026-06-01T04:01:30Z'),
        created_at: new Date('2026-06-01T04:02:00Z'),
      }),
      row({
        review_id: 'question-after',
        person_athlete_name: 'Sample Athlete',
        person_athlete_dob: '2008-06-01',
        question_created_at: new Date('2026-06-01T04:01:00.001Z'),
        answer_created_at: new Date('2026-06-01T04:01:30Z'),
        conversation_created_at: new Date('2026-06-01T04:01:00Z'),
        created_at: new Date('2026-06-01T04:02:00Z'),
      }),
      // Two questions around a pending job: the first queued the job at 23:59 (job start a moment
      // later), the second was stored after midnight while the job was pending. The paired
      // question is the second; the job's start is earlier, so the band is read there.
      row({
        review_id: 'second-question-pending-job',
        metadata: { jobId: 'f1f1f1f1-2222-4333-8444-555555555555' },
        person_athlete_name: 'Sample Athlete',
        person_athlete_dob: '2008-06-01',
        question_created_at: new Date('2026-06-01T04:01:30Z'),
        answer_created_at: new Date('2026-06-01T04:02:00Z'),
        job_created_at: new Date('2026-06-01T03:59:00.500Z'),
        conversation_created_at: new Date('2026-05-31T20:00:00Z'),
        created_at: new Date('2026-06-01T04:03:00Z'),
      }),
      // A job started after its paired question changes nothing: the earlier of the two.
      row({
        review_id: 'job-after-question',
        metadata: { jobId: 'f1f1f1f1-2222-4333-8444-555555555555' },
        person_athlete_name: 'Sample Athlete',
        person_athlete_dob: '2008-06-01',
        question_created_at: new Date('2026-06-01T03:59:00Z'),
        conversation_created_at: new Date('2026-05-31T20:00:00Z'),
        answer_created_at: new Date('2026-06-01T04:02:00Z'),
        job_created_at: new Date('2026-06-01T04:01:30Z'),
        created_at: new Date('2026-06-01T04:03:00Z'),
      }),
      // A stored job is used, not the conversation's start: one queued past the minute after the
      // birthday, in a conversation begun before it, reads adult.
      row({
        review_id: 'job-stored-after-birthday',
        metadata: { jobId: 'f1f1f1f1-2222-4333-8444-555555555555' },
        person_athlete_name: 'Sample Athlete',
        person_athlete_dob: '2008-06-01',
        question_created_at: new Date('2026-06-01T04:01:30Z'),
        answer_created_at: new Date('2026-06-01T04:02:00Z'),
        job_created_at: new Date('2026-06-01T04:01:30.500Z'),
        conversation_created_at: new Date('2026-05-31T20:00:00Z'),
        created_at: new Date('2026-06-01T04:03:00Z'),
      }),
      // The ticket names a job whose row is gone (purged): the conversation's start stands in.
      row({
        review_id: 'job-row-gone',
        metadata: { jobId: 'f1f1f1f1-2222-4333-8444-555555555555' },
        person_athlete_name: 'Sample Athlete',
        person_athlete_dob: '2008-06-01',
        question_created_at: new Date('2026-06-01T04:01:30Z'),
        answer_created_at: new Date('2026-06-01T04:02:00Z'),
        conversation_created_at: new Date('2026-05-31T20:00:00Z'),
        created_at: new Date('2026-06-01T04:03:00Z'),
      }),
      // FAIL CLOSED: the answer is stored but its conversation's row is not (it can only vanish
      // between reads or be inconsistent): under 18, never the answer's or question's time.
      row({
        review_id: 'conversation-vanished',
        person_athlete_name: 'Sample Athlete',
        person_athlete_dob: '2008-06-01',
        question_created_at: new Date('2026-06-01T04:01:30Z'),
        answer_created_at: new Date('2026-06-01T04:02:00Z'),
        created_at: new Date('2026-06-01T04:03:00Z'),
      }),
      row({
        review_id: 'job-and-conversation-vanished',
        metadata: { jobId: 'f1f1f1f1-2222-4333-8444-555555555555' },
        person_athlete_name: 'Sample Athlete',
        person_athlete_dob: '2008-06-01',
        answer_created_at: new Date('2026-06-01T04:02:00Z'),
        created_at: new Date('2026-06-01T04:03:00Z'),
      }),
      // The same ticket naming no job: the paired question rules.
      row({
        review_id: 'no-job-named',
        person_athlete_name: 'Sample Athlete',
        person_athlete_dob: '2008-06-01',
        question_created_at: new Date('2026-06-01T04:01:30Z'),
        answer_created_at: new Date('2026-06-01T04:02:00Z'),
        conversation_created_at: new Date('2026-05-31T20:00:00Z'),
        created_at: new Date('2026-06-01T04:03:00Z'),
      }),
      // With no stored answer, the job's start still counts when it is earlier than the window.
      row({
        review_id: 'gone-job-earlier',
        person_athlete_name: 'Sample Athlete',
        person_athlete_dob: '2008-06-01',
        job_created_at: new Date('2026-06-01T03:59:00Z'),
        created_at: new Date('2026-06-08T05:00:01Z'),
      }),
    ]);
    const reviews = await listHumanReviews('org-a', 'open');
    expect(reviews.map((r) => [r.review_id, r.account_age_band])).toEqual([
      ['edge', 'under_18'],
      ['delayed-answer', 'under_18'],
      ['answer-no-question', 'under_18'],
      ['question-within-the-minute', 'under_18'],
      ['question-after', 'adult'],
      ['second-question-pending-job', 'under_18'],
      ['job-after-question', 'under_18'],
      ['job-stored-after-birthday', 'adult'],
      ['job-row-gone', 'under_18'],
      ['conversation-vanished', 'under_18'],
      ['job-and-conversation-vanished', 'under_18'],
      ['no-job-named', 'adult'],
      ['gone-job-earlier', 'under_18'],
    ]);
    expect(Object.keys(reviews[1])).not.toContain('question_created_at');
    expect(Object.keys(reviews[5])).not.toContain('job_created_at');
    expect(Object.keys(reviews[0])).not.toContain('answer_created_at');
  });

  it('with no stored answer, reads the band at the earliest instant the words can be: the conversation start, else 169 h before the ticket, and a minute earlier still', async () => {
    // 18 at 04:00Z on 2026-06-01 (midnight in the gym's zone). Every ticket here names no stored answer.
    const edge = (review_id: string, overrides: Record<string, unknown>) => row({
      review_id, person_athlete_name: 'Sample Athlete', person_athlete_dob: '2008-06-01', answer_created_at: null, ...overrides,
    });
    mockedQuery.mockResolvedValueOnce([
      // The conversation is still stored: no words in it are older than its start.
      edge('conversation-before', { conversation_created_at: new Date('2026-05-31T20:00:00Z'), created_at: new Date('2026-06-01T04:01:00Z') }),
      edge('conversation-within-the-minute', { conversation_created_at: new Date('2026-06-01T04:00:59.999Z'), created_at: new Date('2026-06-01T04:02:00Z') }),
      edge('conversation-after', { conversation_created_at: new Date('2026-06-01T04:01:00.001Z'), created_at: new Date('2026-06-01T04:02:00Z') }),
      // Cleared or purged: nothing stored says when, so the longest job life (168 h) plus an hour,
      // and the minute, before the ticket.
      edge('gone-within-a-day', { created_at: new Date('2026-06-01T04:01:00Z') }),
      edge('gone-two-days-on', { created_at: new Date('2026-06-03T04:01:00Z') }),
      edge('gone-just-within', { created_at: new Date('2026-06-08T04:59:59Z') }),
      edge('gone-within-the-minute', { created_at: new Date('2026-06-08T05:00:59.999Z') }),
      edge('gone-past-the-window', { created_at: new Date('2026-06-08T05:01:00.001Z') }),
    ]);
    const reviews = await listHumanReviews('org-a', 'open');
    expect(reviews.map((r) => [r.review_id, r.account_age_band])).toEqual([
      ['conversation-before', 'under_18'],
      ['conversation-within-the-minute', 'under_18'],
      ['conversation-after', 'adult'],
      ['gone-within-a-day', 'under_18'],
      ['gone-two-days-on', 'under_18'],
      ['gone-just-within', 'under_18'],
      ['gone-within-the-minute', 'under_18'],
      ['gone-past-the-window', 'adult'],
    ]);
    expect(Object.keys(reviews[0])).not.toContain('conversation_created_at');
  });

  it('gives the age band only from an athlete record, and a missing date of birth is never adult', async () => {
    mockedQuery.mockResolvedValueOnce([
      // 18 on 2026-06-01: a minor when the words were written, whatever the date today.
      row({ review_id: 'minor-then', person_athlete_name: 'Sample Athlete', person_athlete_dob: '2008-06-01', created_at: new Date('2026-05-31T16:00:00Z') }),
      row({ review_id: 'adult', person_athlete_name: 'Sample Athlete', person_athlete_dob: '2000-01-01' }),
      row({ review_id: 'no-dob', person_athlete_name: 'Sample Athlete', person_athlete_dob: null }),
      // No athlete record for a guardian or a coach: no band at all.
      row({ review_id: 'no-record', person_role: 'parent', person_parent_name: 'Sample Guardian', person_athlete_dob: '2012-01-01' }),
      // An athlete login whose record cannot be read (none, or deleted) is never read as adult.
      row({ review_id: 'athlete-no-record', person_role: 'athlete' }),
    ]);
    const reviews = await listHumanReviews('org-a', 'open');
    expect(reviews.map((r) => [r.review_id, r.account_age_band])).toEqual([
      ['minor-then', 'under_18'],
      ['adult', 'adult'],
      ['no-dob', 'age_not_on_record'],
      ['no-record', null],
      ['athlete-no-record', 'age_not_on_record'],
    ]);
  });

  it('names the last reviewer the same way, and nobody when no one has touched the ticket', async () => {
    mockedQuery.mockResolvedValueOnce([
      row({ review_id: 'touched', reviewed: true, reviewer_role: 'organization_admin', reviewer_staff_name: 'Sample Office' }),
      row({ review_id: 'unnamed', reviewed: true, reviewer_role: 'admin' }),
      row({ review_id: 'login-shaped', reviewed: true, reviewer_role: 'admin', reviewer_staff_name: 'office.b@example.test' }),
      row({ review_id: 'untouched', reviewer_role: 'admin', reviewer_staff_name: 'Should Not Show' }),
    ]);
    const reviews = await listHumanReviews('org-a', 'in_review');
    expect(reviews.map((r) => [r.review_id, r.reviewer_name, r.reviewer_role])).toEqual([
      ['touched', 'Sample Office', 'organization_admin'],
      ['unnamed', null, 'admin'],
      ['login-shaped', null, 'admin'],
      ['untouched', null, null],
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
      subject: { role: 'athlete', ageBand: 'under_18' },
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
    // The snapshot statement, then the ticket: nothing else.
    expect(client.query).toHaveBeenCalledTimes(2);
  });

  it("another organization's ticket is null, and nothing else is read", async () => {
    const client = clientReturning([]);
    await expect(loadHumanReviewExchange({ organizationId: 'org-b', reviewId: REVIEW_ID, reader }))
      .resolves.toBeNull();
    expect(client.query).toHaveBeenCalledTimes(2);
    expect(client.query.mock.calls[1][1]).toEqual([REVIEW_ID, 'org-b']);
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

  it("a background answer stored after an 18th birthday is read at its question's time, still a minor's", async () => {
    // 18 at 04:00Z on 2026-06-01 (midnight in the gym's zone). Heavy Bag stored the question at
    // 03:59Z; the job stored its answer at 04:01Z.
    clientReturning([
      [/from pilot\.shadow_human_review_queue/, [ticketRow({ assistantMessageId: ASSISTANT_ID })]],
      [/role = 'assistant'/, [{ message_id: ASSISTANT_ID, content: 'answer', response_state: 'ok', created_at: new Date('2026-06-01T04:01:00Z') }]],
      [/role = 'user'/, [{ message_id: USER_ID, content: 'question', created_at: new Date('2026-06-01T03:59:00Z') }]],
      [/from pilot\.accounts a/, [{ role: 'athlete', dob: '2008-06-01' }]],
    ]);
    const result = await loadHumanReviewExchange({ organizationId: 'org-a', reviewId: REVIEW_ID, reader });
    expect(result).toMatchObject({ recorded: true, subject: { ageBand: 'under_18' } });
    expect(mockedWriteAudit.mock.calls[0][0]).toMatchObject({ details: { subjectAgeBand: 'under_18' } });
  });

  it("an answer stored with no question row is read at its conversation's start, in the ticket's own conversation", async () => {
    // 18 at 04:00Z on 2026-06-01. The answer is at 04:01Z and no question row is stored; the
    // conversation began at 20:00Z on 31 May.
    const client = clientReturning([
      [/from pilot\.shadow_human_review_queue/, [ticketRow({ assistantMessageId: ASSISTANT_ID })]],
      [/role = 'assistant'/, [{ message_id: ASSISTANT_ID, content: 'answer', response_state: 'ok', created_at: new Date('2026-06-01T04:01:00Z') }]],
      [/from pilot\.shadow_chat_sessions/, [{ created_at: new Date('2026-05-31T20:00:00Z') }]],
      [/from pilot\.accounts a/, [{ role: 'athlete', dob: '2008-06-01' }]],
    ]);
    const result = await loadHumanReviewExchange({ organizationId: 'org-a', reviewId: REVIEW_ID, reader });
    expect(result).toMatchObject({ recorded: true, subject: { ageBand: 'under_18' }, userMessage: null });
    const sessionRead = client.query.mock.calls
      .map(([sql, params]) => ({ sql: String(sql), params: params ?? [] }))
      .find((statement) => statement.sql.includes('from pilot.shadow_chat_sessions'));
    expect(sessionRead?.sql).toContain('where conversation_id = $1 and organization_id = $2');
    expect(sessionRead?.params).toEqual([CONVERSATION_ID, 'org-a']);
  });

  it("two questions around a pending job: read at the job's start, the earlier one, in the ticket's own organization and account", async () => {
    // 18 at 04:00Z on 2026-06-01. The first question queued the job at 03:59Z; a second question
    // was stored at 04:01:30Z while the job was pending; the job's answer came at 04:02Z. The
    // paired question is the second.
    const JOB_ID = 'f1f1f1f1-2222-4333-8444-555555555555';
    const client = clientReturning([
      [/from pilot\.shadow_human_review_queue/, [ticketRow({ assistantMessageId: ASSISTANT_ID, jobId: JOB_ID })]],
      [/role = 'assistant'/, [{ message_id: ASSISTANT_ID, content: 'answer', response_state: 'ok', created_at: new Date('2026-06-01T04:02:00Z') }]],
      [/role = 'user'/, [{ message_id: USER_ID, content: 'second question', created_at: new Date('2026-06-01T04:01:30Z') }]],
      [/from pilot\.shadow_jobs/, [{ created_at: new Date('2026-06-01T03:59:00.500Z') }]],
      [/from pilot\.accounts a/, [{ role: 'athlete', dob: '2008-06-01' }]],
    ]);
    const result = await loadHumanReviewExchange({ organizationId: 'org-a', reviewId: REVIEW_ID, reader });
    expect(result).toMatchObject({ recorded: true, subject: { ageBand: 'under_18' } });
    expect(mockedWriteAudit.mock.calls[0][0]).toMatchObject({ details: { subjectAgeBand: 'under_18' } });
    const jobRead = client.query.mock.calls
      .map(([sql, params]) => ({ sql: String(sql), params: params ?? [] }))
      .find((statement) => statement.sql.includes('from pilot.shadow_jobs'));
    expect(jobRead?.sql).toContain('where job_id = $1 and organization_id = $2 and account_id = $3');
    expect(jobRead?.params).toEqual([JOB_ID, 'org-a', 'athlete-9']);
  });

  it("a stored job queued past the minute after an 18th birthday reads adult: the job is used, not the conversation's start", async () => {
    const client = clientReturning([
      [/from pilot\.shadow_human_review_queue/, [ticketRow({ assistantMessageId: ASSISTANT_ID, jobId: 'f1f1f1f1-2222-4333-8444-555555555555' })]],
      [/role = 'assistant'/, [{ message_id: ASSISTANT_ID, content: 'answer', response_state: 'ok', created_at: new Date('2026-06-01T04:02:00Z') }]],
      [/role = 'user'/, [{ message_id: USER_ID, content: 'question', created_at: new Date('2026-06-01T04:01:30Z') }]],
      [/from pilot\.shadow_jobs/, [{ created_at: new Date('2026-06-01T04:01:30.500Z') }]],
      [/from pilot\.shadow_chat_sessions/, [{ created_at: new Date('2026-05-31T20:00:00Z') }]],
      [/from pilot\.accounts a/, [{ role: 'athlete', dob: '2008-06-01' }]],
    ]);
    const result = await loadHumanReviewExchange({ organizationId: 'org-a', reviewId: REVIEW_ID, reader });
    expect(result).toMatchObject({ recorded: true, subject: { ageBand: 'adult' } });
    // The conversation's row is still read, last: it is the check that nothing vanished.
    const sqls = client.query.mock.calls.map(([sql]) => String(sql));
    expect(sqls[sqls.length - 1]).toContain('from pilot.shadow_chat_sessions');
  });

  it("a named job whose row is gone reads at the conversation's start; a job id that is not uuid-shaped is ignored", async () => {
    // 18 at 04:00Z on 2026-06-01. The question is at 04:01:30Z, past the minute; the conversation
    // began at 20:00Z on 31 May.
    for (const [jobId, band, jobReads] of [
      ['f1f1f1f1-2222-4333-8444-555555555555', 'under_18', 1],
      ['not-a-uuid', 'adult', 0],
    ] as const) {
      mockedWriteAudit.mockClear();
      const client = clientReturning([
        [/from pilot\.shadow_human_review_queue/, [ticketRow({ assistantMessageId: ASSISTANT_ID, jobId })]],
        [/role = 'assistant'/, [{ message_id: ASSISTANT_ID, content: 'answer', response_state: 'ok', created_at: new Date('2026-06-01T04:02:00Z') }]],
        [/role = 'user'/, [{ message_id: USER_ID, content: 'question', created_at: new Date('2026-06-01T04:01:30Z') }]],
        [/from pilot\.shadow_chat_sessions/, [{ created_at: new Date('2026-05-31T20:00:00Z') }]],
        [/from pilot\.accounts a/, [{ role: 'athlete', dob: '2008-06-01' }]],
      ]);
      const result = await loadHumanReviewExchange({ organizationId: 'org-a', reviewId: REVIEW_ID, reader });
      expect({ jobId, result }).toMatchObject({ jobId, result: { recorded: true, subject: { ageBand: band } } });
      const calls = client.query.mock.calls.map(([sql, params]) => ({ sql: String(sql), params: params ?? [] }));
      expect({ jobId, jobReads: calls.filter((c) => c.sql.includes('from pilot.shadow_jobs')).length })
        .toEqual({ jobId, jobReads });
      const sessionRead = calls.find((c) => c.sql.includes('from pilot.shadow_chat_sessions'));
      expect({ jobId, sessionRead: sessionRead?.params ?? null }).toEqual({ jobId, sessionRead: [CONVERSATION_ID, 'org-a'] });
    }
  });

  it('reads a minute earlier than the paired question: within the minute after an 18th birthday is a minor\'s, past it adult', async () => {
    for (const [askedAt, band] of [['2026-06-01T04:00:59.999Z', 'under_18'], ['2026-06-01T04:01:00.001Z', 'adult']] as const) {
      clientReturning([
        [/from pilot\.shadow_human_review_queue/, [ticketRow({ assistantMessageId: ASSISTANT_ID })]],
        [/role = 'assistant'/, [{ message_id: ASSISTANT_ID, content: 'answer', response_state: 'ok', created_at: new Date('2026-06-01T04:01:30Z') }]],
        [/role = 'user'/, [{ message_id: USER_ID, content: 'question', created_at: new Date(askedAt) }]],
        [/from pilot\.shadow_chat_sessions/, [{ created_at: new Date('2026-05-31T20:00:00Z') }]],
        [/from pilot\.accounts a/, [{ role: 'athlete', dob: '2008-06-01' }]],
      ]);
      const result = await loadHumanReviewExchange({ organizationId: 'org-a', reviewId: REVIEW_ID, reader });
      expect({ askedAt, result }).toMatchObject({ askedAt, result: { recorded: true, subject: { ageBand: band } } });
    }
  });

  it('reads everything in one REPEATABLE READ snapshot, set before any other statement', async () => {
    const client = clientReturning([
      [/from pilot\.shadow_human_review_queue/, [ticketRow({ assistantMessageId: ASSISTANT_ID })]],
      [/role = 'assistant'/, [{ message_id: ASSISTANT_ID, content: 'answer', response_state: 'ok', created_at: new Date('2026-06-01T04:02:00Z') }]],
    ]);
    await loadHumanReviewExchange({ organizationId: 'org-a', reviewId: REVIEW_ID, reader });
    expect(client.query.mock.calls[0][0]).toBe('set transaction isolation level repeatable read');
    expect(client.query.mock.calls.filter(([sql]) => /isolation level/.test(String(sql)))).toHaveLength(1);
  });

  it("an exchange whose conversation vanishes between reads is read under 18, never at the answer's time", async () => {
    // 18 at 04:00Z on 2026-06-01. The question (04:01:30Z) and answer (04:02Z) are past the minute
    // after the birthday, so with every row in place this reads adult. A purge lands just after
    // the answer is read: the question, the job and the conversation are gone for every read after.
    for (const jobId of [undefined, 'f1f1f1f1-2222-4333-8444-555555555555']) {
      mockedWriteAudit.mockClear();
      let purged = false;
      const client = {
        query: jest.fn<Promise<{ rows: unknown[]; rowCount: number }>, [string, unknown[]?]>(async (sql) => {
          const rows = (() => {
            if (/from pilot\.shadow_human_review_queue/.test(sql)) return [ticketRow({ assistantMessageId: ASSISTANT_ID, ...(jobId ? { jobId } : {}) })];
            if (/role = 'assistant'/.test(sql)) {
              purged = true;
              return [{ message_id: ASSISTANT_ID, content: 'answer', response_state: 'ok', created_at: new Date('2026-06-01T04:02:00Z') }];
            }
            if (/from pilot\.accounts a/.test(sql)) return [{ role: 'athlete', dob: '2008-06-01' }];
            // Every other read comes after the answer's, so after the purge: its rows are gone.
            if (!purged && !/isolation level/.test(sql)) throw new Error(`test bug: read before the answer: ${sql}`);
            return [];
          })();
          return { rows, rowCount: rows.length };
        }),
      };
      mockedWithTransaction.mockImplementation(async (fn) => fn(client as never));
      const result = await loadHumanReviewExchange({ organizationId: 'org-a', reviewId: REVIEW_ID, reader });
      expect({ jobId, result }).toMatchObject({ jobId, result: { recorded: true, subject: { ageBand: 'under_18' } } });
      expect(mockedWriteAudit.mock.calls[0][0]).toMatchObject({ details: { subjectAgeBand: 'under_18' } });
    }
  });

  it('the same exchange with every row in place reads adult (the control for the vanish case)', async () => {
    clientReturning([
      [/from pilot\.shadow_human_review_queue/, [ticketRow({ assistantMessageId: ASSISTANT_ID })]],
      [/role = 'assistant'/, [{ message_id: ASSISTANT_ID, content: 'answer', response_state: 'ok', created_at: new Date('2026-06-01T04:02:00Z') }]],
      [/role = 'user'/, [{ message_id: USER_ID, content: 'question', created_at: new Date('2026-06-01T04:01:30Z') }]],
      [/from pilot\.shadow_chat_sessions/, [{ created_at: new Date('2026-06-01T04:01:15Z') }]],
      [/from pilot\.accounts a/, [{ role: 'athlete', dob: '2008-06-01' }]],
    ]);
    const result = await loadHumanReviewExchange({ organizationId: 'org-a', reviewId: REVIEW_ID, reader });
    expect(result).toMatchObject({ recorded: true, subject: { ageBand: 'adult' } });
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
