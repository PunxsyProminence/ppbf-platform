import { query, queryOne, withTransaction } from './db';
import {
  decidePublicationCompliance,
  reopenRetractedPublication,
  retractPublication,
  submitPublicationForReview,
  suppressPublishedMediaForAthlete,
} from './publication';

/* The consent-set advisory lock is its own statement; these tests script
   client.query call by call, so it is stubbed here and proven against real
   Postgres in consentSetPhantom.pg.test.ts. */
jest.mock('./consentSetLock', () => ({ lockConsentSet: jest.fn(), lockConsentSets: jest.fn() }));

jest.mock('./db', () => ({
  query: jest.fn(),
  queryOne: jest.fn(),
  // publishToResearchLibrary claims the publication and writes the library row
  // in one transaction, so both statements run on a transaction client. The
  // fake returns the pg Result shape ({ rows }) that a real client returns,
  // unlike the module's query() which returns the rows array directly.
  withTransaction: jest.fn(),
}));

const mockQuery = query as jest.Mock;
const mockQueryOne = queryOne as jest.Mock;
const mockWithTransaction = withTransaction as jest.Mock;

beforeEach(() => {
  mockWithTransaction.mockImplementation(
    (work: (client: { query: jest.Mock }) => Promise<unknown>) => work({
      query: jest.fn(async (...args: unknown[]) => ({ rows: (await mockQuery(...args)) ?? [] })) as jest.Mock,
    }),
  );
  // Mirrors the real module: queryOne is query's first row, so a test can queue
  // its rows on mockQuery and assert on one call log either way.
  mockQueryOne.mockImplementation(async (...args: unknown[]) => (await mockQuery(...args))?.[0] ?? null);
});

afterEach(() => {
  jest.clearAllMocks();
});

describe('submitPublicationForReview', () => {
  test('uses a parameterized query -- caller-supplied values are bound params, not interpolated literals', async () => {
    mockQuery.mockResolvedValueOnce([{ publication_id: 'pub-1' }]);

    const maliciousId = "pub-1'; drop table pilot.video_publications; --";
    await submitPublicationForReview('org-1', maliciousId);

    const [sql, params] = mockQuery.mock.calls[0];
    // The malicious string must travel only as a bound parameter value, never
    // concatenated into the SQL text -- so the query text is unaffected by it.
    expect(sql).not.toContain('drop table');
    expect(params).toEqual(['org-1', maliciousId]);
  });

  test('the transition is a compare-and-swap out of draft only', async () => {
    // A stale submit -- a double-click, or a tab left open past an admin's
    // decision -- must not yank an already-decided publication back into the
    // review queue. The status values are the fixed endpoints of this one
    // transition, so they appear in the SQL text rather than as parameters.
    mockQuery.mockResolvedValueOnce([{ publication_id: 'pub-1' }]);

    await submitPublicationForReview('org-1', 'pub-1');

    const [sql] = mockQuery.mock.calls[0];
    expect(sql).toMatch(/set status = 'pending_review'/);
    expect(sql).toMatch(/and status = 'draft'/);
  });

  test('the update is scoped to the acting organization and reports a miss', async () => {
    // publication_id is the sole primary key, so an id belonging to another
    // gym would otherwise be mutated by whoever guesses or is handed it.
    mockQuery.mockResolvedValueOnce([]);

    const applied = await submitPublicationForReview('org-1', 'pub-from-other-org');

    const [sql] = mockQuery.mock.calls[0];
    expect(sql).toMatch(/where organization_id = \$1 and publication_id = \$2/);
    expect(applied).toBe(false);
  });
});

// The check-row insert deliberately carries no organization guard of its own:
// it only runs after the CAS UPDATE in the same transaction matched a row
// scoped by organization_id. These tests pin that ordering -- reordering the
// two statements, or dropping the org or status predicate from the UPDATE,
// is exactly the refactor that would silently file a compliance verdict
// against another gym's publication.
describe('decidePublicationCompliance', () => {
  const params = {
    organizationId: 'org-1',
    publicationId: 'pub-1',
    newStatus: 'approved',
    checkStatus: 'passed',
    checkType: 'compliance',
    details: 'ok',
    decidedByAccountId: 'admin-1',
    expectedCurrentStatus: 'pending_review',
  };

  test('the UPDATE is org-scoped and CAS-guarded, and runs before the check insert', async () => {
    mockQuery
      .mockResolvedValueOnce([{ publication_id: 'pub-1' }])
      .mockResolvedValueOnce([]);

    const applied = await decidePublicationCompliance(params);

    expect(applied).toBe(true);
    const [updateSql, updateParams] = mockQuery.mock.calls[0];
    expect(updateSql).toMatch(/update pilot\.video_publications/);
    expect(updateSql).toMatch(/where organization_id = \$1 and publication_id = \$2 and status = \$7/);
    expect(updateParams[0]).toBe('org-1');
    expect(updateParams[6]).toBe('pending_review');
    const [insertSql] = mockQuery.mock.calls[1];
    expect(insertSql).toMatch(/insert into pilot\.publication_checks/);
  });

  test('a CAS miss writes no check row and reports false', async () => {
    // A cross-org publication_id and an already-decided row both surface as
    // zero UPDATE matches; either way the transaction must file nothing.
    mockQuery.mockResolvedValueOnce([]);

    const applied = await decidePublicationCompliance(params);

    expect(applied).toBe(false);
    expect(mockQuery).toHaveBeenCalledTimes(1);
  });

  test('a verifyBeforeCommit throw aborts before any write', async () => {
    const gate = jest.fn().mockRejectedValueOnce(new Error('consent withdrawn'));

    await expect(
      decidePublicationCompliance({ ...params, verifyBeforeCommit: gate }),
    ).rejects.toThrow('consent withdrawn');

    expect(gate).toHaveBeenCalled();
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test('publishToResearchLibrary honors the same gate: a throw claims nothing', async () => {
    const { publishToResearchLibrary } = await import('./publication');
    const gate = jest.fn().mockRejectedValueOnce(new Error('consent withdrawn'));

    await expect(
      publishToResearchLibrary({
        organizationId: 'org-1',
        publicationId: 'pub-1',
        videoSessionId: 'vid-1',
        title: 't',
        description: 'd',
        verifyBeforeCommit: gate,
      }),
    ).rejects.toThrow('consent withdrawn');

    expect(gate).toHaveBeenCalled();
    expect(mockQuery).not.toHaveBeenCalled();
  });
});

// Retraction is the safeguarding suppression path: these tests pin the CAS
// predicates, the org scoping, and the ordering (publication flip first,
// shelf suppression only after a match) -- the refactors that would
// silently retract another gym's publication, resurrect a decided one, or
// suppress a shelf row whose publication never flipped.
describe('retractPublication', () => {
  const params = {
    organizationId: 'org-1',
    publicationId: 'pub-1',
    suppressedByAccountId: 'admin-1',
    reason: 'guardian_consent_withdrawn',
  };

  test('flips only a published row, org-scoped, then suppresses its shelf rows with attribution', async () => {
    mockQuery
      .mockResolvedValueOnce([{ publication_id: 'pub-1' }])
      .mockResolvedValueOnce([]);

    const applied = await retractPublication(params);

    expect(applied).toBe(true);
    const [flipSql] = mockQuery.mock.calls[0];
    expect(flipSql).toMatch(/set status = 'retracted'/);
    expect(flipSql).toMatch(/where organization_id = \$1 and publication_id = \$2 and status = 'published'/);
    const [shelfSql, shelfParams] = mockQuery.mock.calls[1];
    expect(shelfSql).toMatch(/update pilot\.research_library/);
    expect(shelfSql).toMatch(/set suppressed_at = now\(\)/);
    expect(shelfSql).toMatch(/where organization_id = \$1 and publication_id = \$2 and suppressed_at is null/);
    expect(shelfParams).toEqual(['org-1', 'pub-1', 'admin-1', 'guardian_consent_withdrawn']);
  });

  test('a CAS miss suppresses nothing and reports false', async () => {
    mockQuery.mockResolvedValueOnce([]);

    const applied = await retractPublication(params);

    expect(applied).toBe(false);
    expect(mockQuery).toHaveBeenCalledTimes(1);
  });
});

describe('suppressPublishedMediaForAthlete', () => {
  const params = {
    organizationId: 'org-1',
    athleteId: 'ath-1',
    suppressedByAccountId: 'parent-account-1',
    reason: 'guardian_consent_withdrawn',
  };

  test('locks the guardian links before sweeping, so a racing publish serializes', async () => {
    mockQuery
      .mockResolvedValueOnce([{ parent_id: 'parent-1' }])
      .mockResolvedValueOnce([{ publication_id: 'pub-1' }, { publication_id: 'pub-2' }])
      .mockResolvedValueOnce([]);

    const retracted = await suppressPublishedMediaForAthlete(params);

    expect(retracted).toEqual(['pub-1', 'pub-2']);
    const [lockSql] = mockQuery.mock.calls[0];
    expect(lockSql).toMatch(/from pilot\.guardian_links/);
    expect(lockSql).toMatch(/for update/);
    const [sweepSql] = mockQuery.mock.calls[1];
    expect(sweepSql).toMatch(/set status = 'retracted'/);
    expect(sweepSql).toMatch(/where organization_id = \$1 and athlete_id = \$2 and status = 'published'/);
    const [shelfSql, shelfParams] = mockQuery.mock.calls[2];
    expect(shelfSql).toMatch(/publication_id = any\(\$2\)/);
    expect(shelfParams[1]).toEqual(['pub-1', 'pub-2']);
  });

  test('nothing published means nothing touched on the shelf', async () => {
    mockQuery
      .mockResolvedValueOnce([{ parent_id: 'parent-1' }])
      .mockResolvedValueOnce([]);

    const retracted = await suppressPublishedMediaForAthlete(params);

    expect(retracted).toEqual([]);
    expect(mockQuery).toHaveBeenCalledTimes(2);
  });
});

describe('reopenRetractedPublication', () => {
  const noop = jest.fn(async () => undefined);

  test('the only exit from retracted goes backwards into review with the check reset', async () => {
    mockQuery.mockResolvedValueOnce([{ publication_id: 'pub-1' }]);

    const applied = await reopenRetractedPublication({
      organizationId: 'org-1',
      publicationId: 'pub-1',
      verifyBeforeCommit: noop,
    });

    expect(applied).toBe(true);
    const [sql] = mockQuery.mock.calls[0];
    expect(sql).toMatch(/set status = 'pending_review'/);
    expect(sql).toMatch(/compliance_check_status = 'pending'/);
    // The old approval no longer stands: leaving the prior reviewer's name
    // (or a published_at) on a reopened row would be a false attribution in
    // a safeguarding table.
    expect(sql).toMatch(/published_at = null/);
    expect(sql).toMatch(/approved_by_account_id = null/);
    expect(sql).toMatch(/where organization_id = \$1 and publication_id = \$2 and status = 'retracted'/);
  });

  test('anything not retracted reports a miss', async () => {
    mockQuery.mockResolvedValueOnce([]);

    const applied = await reopenRetractedPublication({
      organizationId: 'org-1',
      publicationId: 'pub-published',
      verifyBeforeCommit: noop,
    });

    expect(applied).toBe(false);
  });

  // A consent retraction (owner decision 2026-08-14; OD-2026-10-05-021 for
  // photo-only) must not be undone while that consent still stands. The
  // consent re-check runs on the reopen's own transaction client, BEFORE the
  // CAS, so a withdrawal cannot commit between the check and the reopen.
  test('the consent re-check runs inside the reopen transaction, on its client, before the UPDATE', async () => {
    const order: string[] = [];
    mockQuery.mockImplementationOnce(async () => {
      order.push('update');
      return [{ publication_id: 'pub-1' }];
    });
    let verifyClient: unknown;
    const verify = jest.fn(async (client: unknown) => {
      verifyClient = client;
      order.push('verify');
    });

    await reopenRetractedPublication({ organizationId: 'org-1', publicationId: 'pub-1', verifyBeforeCommit: verify });

    expect(mockWithTransaction).toHaveBeenCalledTimes(1);
    expect(verifyClient).toBeDefined();
    expect(order).toEqual(['verify', 'update']);
    // The UPDATE runs on the SAME client the check ran on -- the module-level
    // query() would be a different connection, outside the lock.
    const clientCalls = (verifyClient as { query: jest.Mock }).query.mock.calls;
    expect(clientCalls).toHaveLength(1);
    expect(clientCalls[0][0]).toMatch(/update pilot\.video_publications/);
  });

  test('a refused consent re-check reopens nothing', async () => {
    const refusal = Object.assign(new Error('Blocked: photo-only'), { code: 'GUARDIAN_CONSENT_EXCLUDES_VIDEO' });

    await expect(
      reopenRetractedPublication({
        organizationId: 'org-1',
        publicationId: 'pub-1',
        verifyBeforeCommit: async () => {
          throw refusal;
        },
      }),
    ).rejects.toBe(refusal);

    expect(mockQuery).not.toHaveBeenCalled();
  });
});

// M1 from the retraction review: the live-shelf filter IS the leak
// prevention -- getResearchLibrary is the only distribution read, and this
// pin is what fails if anyone drops the suppression (or archived) predicate.
describe('getResearchLibrary serves only the live shelf', () => {
  test('the read excludes suppressed and archived rows in SQL, not in JS', async () => {
    mockQuery.mockResolvedValueOnce([]);

    const { getResearchLibrary } = await import('./publication');
    await getResearchLibrary('org-1');

    const [sql, params] = mockQuery.mock.calls[0];
    expect(sql).toMatch(/from pilot\.research_library/);
    expect(sql).toMatch(/where organization_id = \$1 and archived_at is null and suppressed_at is null/);
    // An archived (or otherwise no longer ready) source video takes its entry off the shelf.
    expect(sql).toMatch(/source_video\.status <> 'ready'/);
    expect(params[0]).toBe('org-1');
  });
});

// tags is `text[] not null default '{}'::text[]`. node-pg passes a bound string
// through verbatim, and Postgres array_in rejects a JSON literal -- so
// JSON.stringify(tags) raised 22P02 on EVERY insert, including the empty
// default, and both publication endpoints returned a generic 500 forever.
describe('array-typed tags reach Postgres as arrays', () => {
  test('createPublication binds tags as a JS array, never a JSON string', async () => {
    mockQuery.mockResolvedValueOnce([{ publication_id: 'pub-1' }]);

    const { createPublication } = await import('./publication');
    await createPublication({
      organizationId: 'org-1',
      videoSessionId: 'vid-1',
      athleteId: 'ath-1',
      submittedByAccountId: 'coach-1',
      publicationType: 'research_library',
      title: 'Jab mechanics',
      description: 'Session review',
      tags: ['jab', 'footwork'],
    });

    const [, params] = mockQuery.mock.calls[0];
    expect(params[8]).toEqual(['jab', 'footwork']);
    expect(typeof params[8]).not.toBe('string');
  });

  test('the empty-tags default is an empty array, not "[]"', async () => {
    mockQuery.mockResolvedValueOnce([{ publication_id: 'pub-1' }]);

    const { createPublication } = await import('./publication');
    await createPublication({
      organizationId: 'org-1',
      videoSessionId: 'vid-1',
      athleteId: 'ath-1',
      submittedByAccountId: 'coach-1',
      publicationType: 'private_archive',
      title: 'Untagged',
      description: '',
    });

    const [, params] = mockQuery.mock.calls[0];
    expect(params[8]).toEqual([]);
  });

  test('publishToResearchLibrary binds tags as a JS array too', async () => {
    // First statement claims the publication for the organization, second
    // writes the library row.
    mockQuery
      .mockResolvedValueOnce([{ publication_id: 'pub-1' }])
      .mockResolvedValueOnce([]);

    const { publishToResearchLibrary } = await import('./publication');
    const libraryId = await publishToResearchLibrary({
      verifyBeforeCommit: async () => {},
      organizationId: 'org-1',
      publicationId: 'pub-1',
      videoSessionId: 'vid-1',
      title: 'Jab mechanics',
      description: 'Session review',
      tags: ['jab'],
    });

    expect(libraryId).toEqual(expect.stringContaining('lib_'));
    const [, params] = mockQuery.mock.calls[1];
    expect(params[6]).toEqual(['jab']);
  });
});

// research_library's foreign keys accept any organization's publication_id, so
// only the claim step keeps a publish inside the caller's gym. If that step is
// ever reordered after the insert, another gym's publication id lands a row on
// this gym's shelf and the caller is told it worked.
describe('publishing is refused when the publication belongs to another gym', () => {
  test('no library row is written and no library id is returned', async () => {
    mockQuery.mockResolvedValueOnce([]);

    const { publishToResearchLibrary } = await import('./publication');
    const libraryId = await publishToResearchLibrary({
      verifyBeforeCommit: async () => {},
      organizationId: 'org-1',
      publicationId: 'pub-from-another-gym',
      videoSessionId: 'vid-1',
      title: 'Jab mechanics',
      description: 'Session review',
    });

    expect(libraryId).toBeNull();
    expect(mockQuery).toHaveBeenCalledTimes(1);
    expect(mockQuery.mock.calls[0][0]).toContain('update pilot.video_publications');
  });

  test('the claim is scoped by organization before anything is written', async () => {
    mockQuery
      .mockResolvedValueOnce([{ publication_id: 'pub-1' }])
      .mockResolvedValueOnce([]);

    const { publishToResearchLibrary } = await import('./publication');
    await publishToResearchLibrary({
      verifyBeforeCommit: async () => {},
      organizationId: 'org-1',
      publicationId: 'pub-1',
      videoSessionId: 'vid-1',
      title: 'Jab mechanics',
      description: '',
    });

    const [claimSql, claimParams] = mockQuery.mock.calls[0];
    expect(claimSql).toContain('organization_id = $1');
    expect(claimParams).toEqual(['org-1', 'pub-1']);
    expect(mockQuery.mock.calls[1][0]).toContain('insert into pilot.research_library');
  });
});

// A draft reaching the research library is the failure this guards: the claim
// is the last gate a publish passes, so the clearance predicate has to live in
// the same statement that flips the row to 'published'.
describe('the claim will not publish a publication that is not cleared', () => {
  test('the claim demands approved status and passed compliance checks', async () => {
    mockQuery
      .mockResolvedValueOnce([{ publication_id: 'pub-1' }])
      .mockResolvedValueOnce([]);

    const { publishToResearchLibrary } = await import('./publication');
    await publishToResearchLibrary({
      verifyBeforeCommit: async () => {},
      organizationId: 'org-1',
      publicationId: 'pub-1',
      videoSessionId: 'vid-1',
      title: 'Jab mechanics',
      description: '',
    });

    const [claimSql] = mockQuery.mock.calls[0];
    expect(claimSql).toMatch(/status = 'approved'/);
    expect(claimSql).toMatch(/compliance_check_status = 'passed'/);
  });

  test('an uncleared publication writes no library row and returns no library id', async () => {
    mockQuery.mockResolvedValueOnce([]);

    const { publishToResearchLibrary } = await import('./publication');
    const libraryId = await publishToResearchLibrary({
      verifyBeforeCommit: async () => {},
      organizationId: 'org-1',
      publicationId: 'pub-still-a-draft',
      videoSessionId: 'vid-1',
      title: 'Jab mechanics',
      description: '',
    });

    expect(libraryId).toBeNull();
    expect(mockQuery).toHaveBeenCalledTimes(1);
  });
});

// The read behind GET /api/pilot/publications/create. It was organization-wide
// for every caller, which handed a coach the publication rows -- video ids,
// athlete ids, and compliance/consent state -- of children on other coaches'
// rosters, footage their own GET /api/pilot/video/list withholds from them.
// The scope is a predicate on the statement, so no unreachable athlete's row
// is ever fetched into the process to be filtered afterwards.
// VIDREVIEW-1 PR b2: the compliance queue's waiting lists read OLDEST first.
describe('getOrganizationPublications oldest first (VIDREVIEW-1 PR b2)', () => {
  test('oldestFirst orders ascending on the truncated date and the id, with no position when there is none', async () => {
    mockQuery.mockResolvedValueOnce([]);
    const { getOrganizationPublications } = await import('./publication');
    await getOrganizationPublications('org-1', { status: 'pending_review', oldestFirst: true, limit: 51 });
    const [sql, params] = mockQuery.mock.calls[0];
    expect(sql).toContain("order by date_trunc('milliseconds', created_at) asc, publication_id asc limit");
    expect(sql).not.toContain('::timestamptz');
    expect(params).toEqual(['org-1', 'pending_review', 51]);
  });

  test('a position is a strict row-wise ">" on the same truncation, after the organization and status filters', async () => {
    mockQuery.mockResolvedValueOnce([]);
    const { getOrganizationPublications } = await import('./publication');
    await getOrganizationPublications('org-1', {
      status: 'draft',
      oldestFirst: true,
      limit: 51,
      after: { createdAt: '2026-08-01T00:00:49.000Z', publicationId: 'pub-049' },
    });
    const [sql, params] = mockQuery.mock.calls[0];
    expect(sql).toContain("(date_trunc('milliseconds', created_at), publication_id) > ($3::timestamptz, $4::text)");
    expect(sql.indexOf('organization_id = $1')).toBeLessThan(sql.indexOf('> ($3::timestamptz'));
    expect(params).toEqual(['org-1', 'draft', '2026-08-01T00:00:49.000Z', 'pub-049', 51]);
  });

  test('without oldestFirst the order is unchanged: newest first, no position', async () => {
    mockQuery.mockResolvedValueOnce([]);
    const { getOrganizationPublications } = await import('./publication');
    await getOrganizationPublications('org-1', { status: 'published', limit: 500 });
    const [sql] = mockQuery.mock.calls[0];
    expect(sql).toContain('order by created_at desc limit');
  });
});

describe('getOrganizationPublications athlete scope', () => {
  test('a supplied scope becomes a bound SQL predicate, not a post-query filter', async () => {
    mockQuery.mockResolvedValueOnce([]);

    const { getOrganizationPublications } = await import('./publication');
    await getOrganizationPublications('org-1', { athleteIds: ['ath-mine', 'ath-also-mine'] });

    const [sql, params] = mockQuery.mock.calls[0];
    expect(sql).toMatch(/athlete_id = any\(\$2::text\[\]\)/);
    expect(params[1]).toEqual(['ath-mine', 'ath-also-mine']);
  });

  // The fail-closed case, and the one a truthiness check would get wrong: a
  // coach whose only coverage grant just lapsed reaches nobody, and "nobody"
  // must stay a scope. Dropping the predicate here would widen the read to the
  // entire organization at precisely the moment access ended.
  test('an EMPTY scope still emits the predicate -- it matches nothing, it does not disappear', async () => {
    mockQuery.mockResolvedValueOnce([]);

    const { getOrganizationPublications } = await import('./publication');
    await getOrganizationPublications('org-1', { athleteIds: [] });

    const [sql, params] = mockQuery.mock.calls[0];
    expect(sql).toMatch(/athlete_id = any\(\$2::text\[\]\)/);
    expect(params[1]).toEqual([]);
  });

  // The admin compliance console reads this same function organization-wide on
  // purpose (owner decision, 2026-08-14: an org admin must reach a departed
  // coach's drafts). Omitting the scope has to keep meaning exactly that.
  test('an omitted scope stays organization-wide, which is the admin console contract', async () => {
    mockQuery.mockResolvedValueOnce([]);

    const { getOrganizationPublications } = await import('./publication');
    await getOrganizationPublications('org-1', { status: 'pending_review' });

    const [sql, params] = mockQuery.mock.calls[0];
    // athlete_id is a selected COLUMN either way; what must be absent is the
    // scoping predicate.
    expect(sql).not.toMatch(/athlete_id = any/);
    expect(params).toEqual(['org-1', 'pending_review', 50]);
  });
});

describe('getPublicationForPublish', () => {
  test('reads the row scoped to the acting organization', async () => {
    mockQuery.mockResolvedValueOnce([]);

    const { getPublicationForPublish } = await import('./publication');
    const row = await getPublicationForPublish('org-1', 'pub-from-another-gym');

    const [sql, params] = mockQuery.mock.calls[0];
    expect(sql).toMatch(/where organization_id = \$1 and publication_id = \$2/);
    expect(params).toEqual(['org-1', 'pub-from-another-gym']);
    expect(row).toBeNull();
  });
});

// VIDPRIV-1 10E-F1 (Overwatch ruling C on #2670): a Private Archive never
// reaches the gym-wide shelf -- not through the claim, and not through the
// shelf read for a row published before the claim refused it. The real-SQL
// proof, per reading role, is in publicationRetraction.pg.test.ts.
describe('a Private Archive stays off the research library', () => {
  test('the publish gate reads the publication type', async () => {
    mockQuery.mockResolvedValueOnce([]);
    const { getPublicationForPublish } = await import('./publication');
    await getPublicationForPublish('org-1', 'pub-1');
    expect(mockQuery.mock.calls[0][0]).toMatch(/publication_type/);
  });

  test('the claim itself refuses a Private Archive', async () => {
    mockQuery.mockResolvedValueOnce([]);
    const { publishToResearchLibrary } = await import('./publication');
    const libraryId = await publishToResearchLibrary({
      verifyBeforeCommit: async () => {},
      organizationId: 'org-1',
      publicationId: 'pub-archive',
      videoSessionId: 'vid-1',
      title: 'Jab mechanics',
      description: '',
    });
    expect(mockQuery.mock.calls[0][0]).toMatch(/and publication_type <> 'private_archive'/);
    // No claim, no shelf row.
    expect(libraryId).toBeNull();
    expect(mockQuery).toHaveBeenCalledTimes(1);
  });

  test('the shelf read leaves out a Private Archive row, in SQL', async () => {
    mockQuery.mockResolvedValueOnce([]);
    const { getResearchLibrary } = await import('./publication');
    await getResearchLibrary('org-1');
    expect(mockQuery.mock.calls[0][0]).toMatch(/archived_pub\.publication_type = 'private_archive'/);
  });
});

describe('assertVideoStillPublishable', () => {
  const client = (row: Record<string, unknown> | undefined) => ({
    query: jest.fn().mockResolvedValue({ rows: row ? [row] : [] }),
  });

  test('a ready Film Study video passes, read FOR SHARE in the organization', async () => {
    const { assertVideoStillPublishable } = await import('./publication');
    const c = client({ status: 'ready', capture_take_id: null });
    await expect(assertVideoStillPublishable(c, 'org-1', 'vid-1')).resolves.toBeUndefined();
    const [sql, params] = c.query.mock.calls[0];
    expect(sql).toMatch(/for share/);
    expect(params).toEqual(['org-1', 'vid-1']);
  });

  test.each([
    ['not yet released', { status: 'uploaded', capture_take_id: null }],
    ['quarantined', { status: 'quarantined', capture_take_id: null }],
    ['teaching footage', { status: 'ready', capture_take_id: 'take-1' }],
    ['gone', undefined],
  ])('a video that is %s is refused with VIDEO_NOT_PUBLISHABLE', async (_label, row) => {
    const { assertVideoStillPublishable } = await import('./publication');
    await expect(assertVideoStillPublishable(client(row), 'org-1', 'vid-1')).rejects.toMatchObject({
      status: 409,
      code: 'VIDEO_NOT_PUBLISHABLE',
    });
  });
});
