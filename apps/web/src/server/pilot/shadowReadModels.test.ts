import { query, queryOne } from './db';
import { assertConsentCoversVideo } from './videoPlaybackConsent';
import { FAMILY_HIDDEN_EVENT_NAMES, FAMILY_HIDDEN_METRIC_NAMES, FAMILY_READABLE_ENTITY_ID_TYPES, listShadowEvents, listShadowTelemetry, listShadowAuthorityChecks, getShadowReviewProjection, getShadowResearchProjection, getShadowKnowledgeProjection, getShadowObservationProjection } from './shadowReadModels';
import { LIBRARY_QUESTION_COACH_SENTENCE } from './researchFamilyView';
import type { ShadowReadContext } from './shadowReadModels';
import type { PilotRole } from './contracts';
import { COACH_ALLOWED_AUDIT_ENTITY_TYPES, FAMILY_ALLOWED_AUDIT_ENTITY_TYPES } from './auditReadAllowlist';

jest.mock('./videoPlaybackConsent', () => ({
  assertConsentCoversVideo: jest.fn(async () => undefined),
}));
jest.mock('./videoClipTags', () => ({
  untaggedVideoSql: jest.fn(async () => 'and /* untagged */ true'),
}));
jest.mock('./db', () => ({
  query: jest.fn(),
  queryOne: jest.fn(),
}));

const mockQuery = query as jest.Mock;
// Only the athlete arm uses it: the live-row read behind accessibleAthleteIds.
const mockQueryOne = queryOne as jest.Mock;

afterEach(() => {
  jest.clearAllMocks();
});

function context(overrides: Partial<ShadowReadContext>): ShadowReadContext {
  return {
    organizationId: 'org-1',
    actorAccountId: 'acct-1',
    actorRole: 'coach',
    athleteId: null,
    ...overrides,
  };
}

/**
 * A coach's scope is now resolved through athleteIdsForCoach, which runs its
 * own query against the same mocked `query`. Every coach-context test
 * therefore answers that lookup FIRST -- it is call 0, and the read-model's
 * own query is the one after it.
 */
function answerCoachRoster(athleteIds: string[]): void {
  mockQuery.mockResolvedValueOnce(athleteIds.map((athlete_id) => ({ athlete_id })));
}

// The bind parameters carry the values; the SQL carries the predicate they are
// bound into. Pinning only one of the two lets the other be deleted silently:
// a correct athlete list bound into a query that no longer filters on it reads
// exactly like a fix. Whitespace is normalized so the assertions survive
// reformatting but not a removed disjunct.
function sqlOf(callIndex: number): string {
  return String(mockQuery.mock.calls[callIndex][0]).replace(/--[^\n]*/g, ' ').replace(/\s+/g, ' ').trim();
}

describe('listShadowEvents athlete scoping', () => {
  test('athlete role restricts the query to their own athleteId only', async () => {
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' }); // their live row
    mockQuery.mockResolvedValueOnce([]);
    await listShadowEvents(context({ actorRole: 'athlete', athleteId: 'ath-1' }));

    // The live-row read, in the actor's own gym.
    expect(mockQueryOne.mock.calls[0][1]).toEqual(['org-1', 'ath-1']);
    expect(String(mockQueryOne.mock.calls[0][0])).toContain('deleted_at is null');

    const params = mockQuery.mock.calls[0][1];
    const restrictToAthleteIds = params[8];
    const includeUnscopedRows = params[9];
    expect(restrictToAthleteIds).toEqual(['ath-1']);
    expect(includeUnscopedRows).toBe(false);
  });

  test('a deleted athlete (no live row) gets a scope that matches nothing', async () => {
    mockQueryOne.mockResolvedValueOnce(null);
    mockQuery.mockResolvedValueOnce([]);
    await listShadowEvents(context({ actorRole: 'athlete', athleteId: 'ath-1' }));

    const params = mockQuery.mock.calls[0][1];
    expect(params[8]).toEqual(['__unbound_athlete__']);
    expect(params[9]).toBe(false);
  });

  test('parent role restricts the query to their linked athletes, not the whole org', async () => {
    // First call: guardian_links lookup inside resolveAthleteScope.
    mockQuery.mockResolvedValueOnce([{ athlete_id: 'ath-linked-1' }, { athlete_id: 'ath-linked-2' }]);
    // Second call: the actual shadow_events query.
    mockQuery.mockResolvedValueOnce([]);

    await listShadowEvents(context({ actorRole: 'parent', actorAccountId: 'parent-acct-1' }));

    const guardianLinksCallParams = mockQuery.mock.calls[0][1];
    expect(guardianLinksCallParams).toEqual(['org-1', 'parent-acct-1']);

    const eventsCallParams = mockQuery.mock.calls[1][1];
    const restrictToAthleteIds = eventsCallParams[8];
    expect(restrictToAthleteIds).toEqual(['ath-linked-1', 'ath-linked-2']);
    // A guardian reads their child's rows, not the gym's operational stream.
    expect(eventsCallParams[9]).toBe(false);
  });

  test('parent with no linked athletes gets a scope that matches nothing, not the whole org', async () => {
    mockQuery.mockResolvedValueOnce([]); // no guardian links found
    mockQuery.mockResolvedValueOnce([]);

    await listShadowEvents(context({ actorRole: 'parent' }));

    const eventsCallParams = mockQuery.mock.calls[1][1];
    expect(eventsCallParams[8]).toEqual(['__unbound_athlete__']);
  });

  test('volunteer role excludes all athlete-scoped rows instead of seeing every athlete in the org', async () => {
    mockQuery.mockResolvedValueOnce([]);
    await listShadowEvents(context({ actorRole: 'volunteer' }));

    const params = mockQuery.mock.calls[0][1];
    // The EMPTY list, never null: `= any('{}')` is false for every row, so no
    // athlete-tied row matches. Null would mean "unrestricted" and is what the
    // organization admin gets.
    expect(params[8]).toEqual([]);
    expect(params[9]).toBe(true); // athlete-free operational rows still visible
  });

  // Issue #1480 (Jason, 2026-10-12): a coach's reach is the whole gym. The
  // coach's scope is every live athlete of THEIR organization -- an explicit
  // list, never null (null is the admin's scope and would also admit intake
  // cases that name nobody, which stay the filer's).
  test('a coach is scoped to every live athlete of their own gym, as an explicit list', async () => {
    answerCoachRoster(['ath-mine-1', 'ath-mine-2']);
    mockQuery.mockResolvedValueOnce([]);

    await listShadowEvents(context({ actorRole: 'coach', actorAccountId: 'coach-1' }));

    // The gym's live athletes, read for the session's organization only.
    expect(mockQuery.mock.calls[0][1]).toEqual(['org-1']);
    expect(sqlOf(0)).toContain('deleted_at is null');
    expect(sqlOf(0)).not.toContain('coach_id');

    const params = mockQuery.mock.calls[1][1];
    expect(params[8]).toEqual(['ath-mine-1', 'ath-mine-2']);
    expect(params[9]).toBe(true);
  });

  test('a coach who currently reaches no athlete gets the empty set, never null', async () => {
    answerCoachRoster([]);
    mockQuery.mockResolvedValueOnce([]);

    await listShadowEvents(context({ actorRole: 'coach' }));

    // Null here would be "unrestricted" -- the exact defect. An empty roster
    // is a real answer: no athlete's rows, and the operational feed intact.
    expect(mockQuery.mock.calls[1][1][8]).toEqual([]);
    expect(mockQuery.mock.calls[1][1][9]).toBe(true);
  });

  test.each(['organization_admin', 'admin'] as const)(
    '%s stays unrestricted across the whole organization',
    async (actorRole) => {
      mockQuery.mockResolvedValueOnce([]);
      await listShadowEvents(context({ actorRole }));

      const params = mockQuery.mock.calls[0][1];
      expect(params[8]).toBeNull();
      expect(params[9]).toBe(true);
    },
  );

  test.each(['platform_owner', 'board', 'staff'] as const)(
    '%s reaches no athlete-tied row -- assertActorCanAccessAthlete refuses each of them outright',
    async (actorRole) => {
      // platform_owner and board are refused by name in
      // assertActorCanAccessAthlete; staff falls through its final refusal
      // exactly as volunteer does. shadowRoleSets.ts additionally states the
      // Omega tier "must never reach protected health information ... in any
      // organization", which an org-wide unredacted pain-report read is.
      mockQuery.mockResolvedValueOnce([]);
      await listShadowEvents(context({ actorRole }));

      const params = mockQuery.mock.calls[0][1];
      expect(params[8]).toEqual([]);
      expect(params[9]).toBe(true);
    },
  );

  test('the events boundary keeps the athlete list and the athlete-free rows as separate disjuncts', async () => {
    // With the athlete list alone the predicate is EXCLUSIVE: only rows tied
    // to those ids match, so scoping a coach and stopping there would delete
    // every intake/library/formula/job event from their feed. Measured on a
    // real PostgreSQL 16 over an 8-row fixture: 5 rows survive with both
    // disjuncts, 1 with the athlete list alone.
    answerCoachRoster(['ath-mine']);
    mockQuery.mockResolvedValueOnce([]);
    await listShadowEvents(context({ actorRole: 'coach' }));

    // Which athletes a row names is computed over the whole payload (audit
    // CL-A1/CL-C6); shadowEventAthleteScope.pg.test.ts proves the rows each
    // role reads on a real Postgres. Pinned here: both disjuncts survive, the
    // athlete-tied one demands EVERY named athlete, and the athlete-free one
    // refuses a row that merely mentions an athlete.
    const sql = sqlOf(1);
    expect(sql).toContain("strict $.**");
    expect(sql).toContain("e.payload");
    expect(sql).toContain(
      '$9::text[] is null or (cardinality(tie.athlete_ids) > 0 and tie.athlete_ids <@ $9::text[] and not tie.unresolved_athlete) or ($10::boolean and cardinality(tie.athlete_ids) = 0 and not tie.mentions_athlete and not tie.unresolved_athlete)',
    );
  });
});

describe('listShadowTelemetry athlete scoping', () => {
  test('volunteer role excludes athlete-tied telemetry', async () => {
    mockQuery.mockResolvedValueOnce([]);
    await listShadowTelemetry(context({ actorRole: 'volunteer' }));

    const params = mockQuery.mock.calls[0][1];
    expect(params[6]).toEqual([]);
    expect(params[7]).toBe(true);
  });

  test('a coach is scoped to their own roster here too', async () => {
    answerCoachRoster(['ath-mine']);
    mockQuery.mockResolvedValueOnce([]);

    await listShadowTelemetry(context({ actorRole: 'coach', actorAccountId: 'coach-1' }));

    const params = mockQuery.mock.calls[1][1];
    expect(params[6]).toEqual(['ath-mine']);
    expect(params[7]).toBe(true);
  });

  test('telemetry treats a row as athlete-free only when no dimension names an athlete', async () => {
    // dimensions->>'athlete_id' is null alone is not enough: a blob naming an
    // athlete through entity_type/entity_id or owner_entity_id is athlete-tied
    // whether or not it also carries athlete_id, and the athlete-free disjunct
    // would hand it back to the very roles the first disjunct excluded.
    mockQuery.mockResolvedValueOnce([]);
    await listShadowTelemetry(context({ actorRole: 'volunteer' }));

    const sql = sqlOf(0);
    expect(sql).toContain("$7::text[] is null or dimensions->>'athlete_id' = any($7::text[])");
    expect(sql).toContain("dimensions->>'entity_id' = any($7::text[])");
    expect(sql).toContain("dimensions->>'owner_entity_id' = any($7::text[])");
    expect(sql).toContain(
      "or ( $8::boolean and dimensions->>'athlete_id' is null and dimensions->>'owner_entity_id' is null and dimensions->>'entity_type' is distinct from 'athlete' )",
    );
  });
});

/*
 * #1558 item three: the review projection's "latest event of the case" reads
 * the same rows a family reader is allowed through listShadowEvents.
 * shadowEventAthleteScope.pg.test.ts shows it on real rows.
 */
describe('getShadowReviewProjection under the family rules', () => {
  const lateral = () => String(mockQuery.mock.calls.find(([sql]) => String(sql).includes('from pilot.intake_cases c'))?.[0])
    .replace(/--[^\n]*/g, ' ').replace(/\s+/g, ' ');
  const itemsParams = () => (mockQuery.mock.calls.find(([sql]) => String(sql).includes('from pilot.intake_cases c'))?.[1] ?? []) as unknown[];

  afterEach(() => {
    mockQuery.mockReset();
  });

  test('the latest-event lateral carries the three family rules', async () => {
    mockQuery.mockImplementation((sql: string) => Promise.resolve(String(sql).includes('count(*)') ? [{ count: '0' }] : []));
    await getShadowReviewProjection(context({ actorRole: 'parent', actorAccountId: 'parent-1' }));

    expect(lateral()).toContain(
      "and ($9::text <> 'own' or left(e.event_name, length('SHADOW_AUDIT_')) <> 'SHADOW_AUDIT_' or e.entity_type = any($10::text[])) "
      + "and ($9::text <> 'own' or e.event_name <> all($11::text[])) "
      + "and ($9::text <> 'own' or e.actor_role is distinct from 'parent' or e.actor_account_id = $8) "
      + 'order by e.created_at desc limit 1',
    );
    const params = itemsParams();
    expect(params[7]).toBe('parent-1');
    expect(params[8]).toBe('own');
    expect(params[9]).toEqual([]);
    expect(params[10]).toEqual(['SHADOW_INTAKE_DOMAIN_UPSERTED']);
  });

  test.each([['coach', 'coach'], ['organization_admin', 'admin']] as const)('a %s reads with reach %s, so none of the rules apply', async (actorRole, reach) => {
    mockQuery.mockImplementation((sql: string) => Promise.resolve(String(sql).includes('count(*)') ? [{ count: '0' }] : []));
    await getShadowReviewProjection(context({ actorRole }));

    expect(itemsParams()[8]).toBe(reach);
  });
});

describe('getShadowReviewProjection athlete scoping', () => {
  test('parent only sees review items for their linked athletes', async () => {
    mockQuery.mockResolvedValueOnce([{ athlete_id: 'ath-linked-1' }]); // guardian links
    mockQuery.mockResolvedValueOnce([]); // items query
    mockQuery.mockResolvedValueOnce([{ count: '0' }]); // total query

    await getShadowReviewProjection(context({ actorRole: 'parent', actorAccountId: 'parent-1' }));

    // Indexed explicitly rather than from the end: the scope now binds two
    // values, and "the last parameter" would silently start meaning the flag.
    const itemsParams = mockQuery.mock.calls[1][1];
    const totalParams = mockQuery.mock.calls[2][1];
    expect(itemsParams[5]).toEqual(['ath-linked-1']);
    expect(itemsParams[6]).toBe(false);
    expect(totalParams[3]).toEqual(['ath-linked-1']);
    expect(totalParams[4]).toBe(false);
  });

  test('a coach is scoped to their roster, and to the unattributed cases they filed themselves', async () => {
    // CL-A10: the unattributed half used to admit every coach to every case
    // with no athlete yet. It is now the case gate's own rule: the coach who
    // filed it, bound as the actor.
    answerCoachRoster(['ath-mine']);
    mockQuery.mockResolvedValueOnce([]); // items query
    mockQuery.mockResolvedValueOnce([{ count: '0' }]); // total query

    await getShadowReviewProjection(context({ actorRole: 'coach', actorAccountId: 'coach-1' }));

    const itemsParams = mockQuery.mock.calls[1][1];
    const totalParams = mockQuery.mock.calls[2][1];
    expect(itemsParams[5]).toEqual(['ath-mine']);
    expect(itemsParams[6]).toBe(true);
    expect(itemsParams[7]).toBe('coach-1');
    expect(totalParams[3]).toEqual(['ath-mine']);
    expect(totalParams[4]).toBe(true);
    expect(totalParams[5]).toBe('coach-1');
  });

  test('the items query and the count query carry the identical boundary', async () => {
    // Different predicates here mean the caller pages through one set of rows
    // against another set's total.
    answerCoachRoster(['ath-mine']);
    mockQuery.mockResolvedValueOnce([]);
    mockQuery.mockResolvedValueOnce([{ count: '0' }]);

    await getShadowReviewProjection(context({ actorRole: 'coach' }));

    // CL-A10: every athlete the case names must be in reach (not just the
    // column), and an unattributed case only reaches the account that filed it.
    expect(sqlOf(1)).toContain(
      "$6::text[] is null or ( cardinality(subj.athlete_ids) > 0 and subj.athlete_ids <@ $6::text[] ) or ( cardinality(subj.athlete_ids) = 0 and $7::boolean and c.submitted_by_account_id = $8::text )",
    );
    expect(sqlOf(2)).toContain(
      "$4::text[] is null or ( cardinality(subj.athlete_ids) > 0 and subj.athlete_ids <@ $4::text[] ) or ( cardinality(subj.athlete_ids) = 0 and $5::boolean and c.submitted_by_account_id = $6::text )",
    );
    // Both read the document owners, not the column alone.
    for (const call of [1, 2]) {
      expect(sqlOf(call)).toContain("owner_doc.owner_entity_type = 'athlete'");
      expect(sqlOf(call)).not.toContain('c.primary_athlete_id is null)');
    }
  });

  test('an organization admin remains unrestricted across the whole organization', async () => {
    mockQuery.mockResolvedValueOnce([]); // items query
    mockQuery.mockResolvedValueOnce([{ count: '0' }]); // total query

    await getShadowReviewProjection(context({ actorRole: 'organization_admin' }));

    const itemsParams = mockQuery.mock.calls[0][1];
    expect(itemsParams[5]).toBeNull();
    expect(itemsParams[6]).toBe(true);
  });

  test('a volunteer reads no athlete-tied intake case', async () => {
    // The review projection binds restrictToAthleteIds only. Under the old
    // encoding a volunteer's scope was null here -- "unrestricted" -- so every
    // case in the organization, athlete and all, reached them through
    // /api/pilot/shadow/review-projection.
    mockQuery.mockResolvedValueOnce([]);
    mockQuery.mockResolvedValueOnce([{ count: '0' }]);

    await getShadowReviewProjection(context({ actorRole: 'volunteer' }));

    expect(mockQuery.mock.calls[0][1][5]).toEqual([]);
    expect(mockQuery.mock.calls[0][1][6]).toBe(true);
  });
});

describe('sanitizeEventPayload', () => {
  test("a coach keeps the pain-report detail their own athlete's feed label is built from", async () => {
    // describePainReportEvent renders location, pain_type and severity_1_10
    // into the coach's observation feed. None of those survive the safe-key
    // filter, so redacting a coach would blank the label. This is legitimate
    // only because the scope above now limits a coach to their own athletes;
    // the two are a pair and neither stands alone.
    answerCoachRoster(['ath-mine']);
    mockQuery.mockResolvedValueOnce([
      {
        shadow_event_id: 1,
        organization_id: 'org-1',
        event_name: 'SHADOW_ATHLETE_PAIN_REPORT_PENDING_REVIEW',
        entity_type: 'athlete',
        entity_id: 'ath-mine',
        actor_account_id: 'acct-1',
        actor_role: 'athlete',
        payload: { athlete_id: 'ath-mine', severity_1_10: 8, location: 'left knee', pain_type: 'sharp' },
        created_at: '2026-08-17T00:00:00.000Z',
      },
    ]);

    const rows = await listShadowEvents(context({ actorRole: 'coach' }));

    expect(rows[0].payload).toEqual({
      athlete_id: 'ath-mine',
      severity_1_10: 8,
      location: 'left knee',
      pain_type: 'sharp',
    });
  });

  test('a volunteer gets the safe keys only, never body site or severity', async () => {
    mockQuery.mockResolvedValueOnce([
      {
        shadow_event_id: 1,
        organization_id: 'org-1',
        event_name: 'SHADOW_ATHLETE_PAIN_REPORT_PENDING_REVIEW',
        entity_type: 'athlete',
        entity_id: 'ath-1',
        actor_account_id: 'acct-1',
        actor_role: 'athlete',
        payload: { athlete_id: 'ath-1', severity_1_10: 8, location: 'left knee', pain_type: 'sharp', entity_id: 'ath-1' },
        created_at: '2026-08-17T00:00:00.000Z',
      },
    ]);

    const rows = await listShadowEvents(context({ actorRole: 'volunteer' }));

    expect(rows[0].payload).toEqual({ entity_id: 'ath-1' });
  });
});

/*
 * #1558: WHOSE ENTITY ID A NON-STAFF READER IS SENT.
 *
 * For some entity types the id is a person's: an account id (the login email
 * unless somebody chose otherwise) or a parent_id (`par-` plus that account
 * id). Rows about a guardian name the child, so they reached the athlete and
 * both guardians; one guardian read the other's id here. The mocked query
 * returns the row whatever the role, so these exercise the projection alone
 * (item two has since stopped those particular rows reaching a family reader;
 * shadowEventAthleteScope.pg.test.ts shows which rows still arrive).
 */
describe('entity_id by reader', () => {
  const row = (entityType: string, entityId: string, payload: Record<string, unknown> = {}) => ({
    shadow_event_id: 1,
    organization_id: 'org-1',
    // Not an audit mirror: those take a second, per-role path for a coach.
    event_name: 'SHADOW_INTAKE_DOMAIN_UPSERTED',
    entity_type: entityType,
    entity_id: entityId,
    actor_account_id: 'acct-admin',
    actor_role: 'organization_admin',
    payload,
    created_at: '2026-10-13T00:00:00.000Z',
  });

  // The feed query answers with the row; every scope lookup before it (a
  // parent's linked children, a coach's roster) answers with nothing.
  // clearAllMocks keeps an implementation; this block must not leave one behind.
  afterEach(() => {
    mockQuery.mockReset();
  });

  const feedReturns = (feedRow: ReturnType<typeof row>) => {
    mockQuery.mockImplementation((sql: string) => Promise.resolve(sql.includes('from pilot.shadow_events') ? [feedRow] : []));
  };

  // THE PIN. A type added to this list sends its entity_id to every athlete
  // and guardian whose feed the row reaches; it has to change this test.
  test('the entity types whose id a non-staff reader is sent are exactly these four', () => {
    expect([...FAMILY_READABLE_ENTITY_ID_TYPES]).toEqual(['athlete', 'intake_case', 'intake_document', 'shadow_intake']);
  });

  const PERSON_ID_ROWS: Array<[string, string]> = [
    ['account', 'guardian.two@example.test'],
    ['guardian', 'par-guardian.two@example.test'],
    ['intake_guardian', 'par-guardian.two@example.test:ath-1'],
    ['guardian_link', 'par-guardian.two@example.test'],
    // A type nobody has listed sends null: a new emitter must decide.
    ['some_future_type', 'anything'],
  ];

  describe.each(['parent', 'athlete', 'volunteer', 'staff', 'board'] as const)('for a %s', (actorRole) => {
    test.each(PERSON_ID_ROWS)('a %s row arrives with no entity_id', async (entityType, entityId) => {
      feedReturns(row(entityType, entityId, { entity_id: entityId }));

      const rows = await listShadowEvents(context({ actorRole }));

      expect(rows).toHaveLength(1);
      expect(rows[0].entity_type).toBe(entityType);
      expect(rows[0].entity_id).toBeNull();
      // The payload's own copy goes by the same rule.
      expect(rows[0].payload).toEqual({});
      expect(JSON.stringify(rows)).not.toContain(entityId);
    });

    test.each([
      ['athlete', 'ath-1'],
      ['intake_case', 'case-1'],
      ['intake_document', 'doc-1'],
      ['shadow_intake', 'intake-1'],
    ])('a %s row keeps its id: it is the child or their paperwork', async (entityType, entityId) => {
      feedReturns(row(entityType, entityId));

      const rows = await listShadowEvents(context({ actorRole }));

      expect(rows[0].entity_id).toBe(entityId);
    });

    test('a payload that states its own entity type is judged by that type, not the row\'s', async () => {
      feedReturns(row('athlete', 'ath-1', { entity_type: 'guardian', entity_id: 'par-guardian.two@example.test' }));

      const rows = await listShadowEvents(context({ actorRole }));

      expect(rows[0].payload).toEqual({ entity_type: 'guardian' });
    });
  });

  // The telemetry reader keeps `entity_id` among its safe dimension keys; the
  // same rule decides whether it is one.
  describe('telemetry dimensions', () => {
    const telemetry = (dimensions: Record<string, unknown>) => {
      mockQuery.mockImplementation((sql: string) => Promise.resolve(
        sql.includes('from pilot.shadow_telemetry')
          ? [{ telemetry_id: 1, organization_id: 'org-1', metric_name: 'shadow.intake.domain_upsert', actor_account_id: 'acct-admin', actor_role: 'organization_admin', dimensions, created_at: '2026-10-13T00:00:00.000Z' }]
          : [],
      ));
    };

    test.each(['parent', 'athlete', 'volunteer'] as const)('a %s is not sent a guardian id as a dimension', async (actorRole) => {
      telemetry({ entity_type: 'intake_guardian', entity_id: 'par-guardian.two@example.test:ath-1' });

      const rows = await listShadowTelemetry(context({ actorRole }));

      expect(rows[0].dimensions).toEqual({ entity_type: 'intake_guardian' });
    });

    test.each(['parent', 'athlete', 'volunteer'] as const)('a %s keeps the id of an intake case', async (actorRole) => {
      telemetry({ entity_type: 'intake_case', entity_id: 'case-1' });

      const rows = await listShadowTelemetry(context({ actorRole }));

      expect(rows[0].dimensions).toEqual({ entity_type: 'intake_case', entity_id: 'case-1' });
    });

    test('a coach reads the dimensions whole, as before', async () => {
      telemetry({ entity_type: 'intake_guardian', entity_id: 'par-guardian.two@example.test:ath-1' });

      const rows = await listShadowTelemetry(context({ actorRole: 'coach' }));

      expect(rows[0].dimensions).toEqual({ entity_type: 'intake_guardian', entity_id: 'par-guardian.two@example.test:ath-1' });
    });
  });

  test.each(['coach', 'organization_admin', 'admin', 'platform_owner'] as const)(
    'a %s reads every entity_id, as before',
    async (actorRole) => {
      for (const [entityType, entityId] of PERSON_ID_ROWS) {
        feedReturns(row(entityType, entityId, { entity_id: entityId }));

        const rows = await listShadowEvents(context({ actorRole }));

        expect(rows[0].entity_id).toBe(entityId);
        expect(rows[0].payload).toEqual({ entity_id: entityId });
      }
    },
  );
});

describe('actor_account_id in the events feed (staff only)', () => {
  // The payload sanitizer never touched the row's own columns, so every
  // non-staff caller of listShadowEvents received the staff account id that
  // wrote the event (intake lane review, 2026-10-06). The account id is the
  // actor identifier; actor_role is a label, not an identity, and the SQL
  // tie relies on it, so it stays.
  function staffWrittenRow() {
    return {
      shadow_event_id: 7,
      organization_id: 'org-1',
      event_name: 'SHADOW_INTAKE_DOCUMENT_ROUTED',
      entity_type: 'intake_case',
      entity_id: 'case-1',
      actor_account_id: 'coach-acct-secret',
      actor_role: 'coach',
      payload: { intake_case_id: 'case-1', routed_queue: 'coach_review' },
      created_at: '2026-10-06T00:00:00.000Z',
    };
  }

  test.each<PilotRole>(['parent', 'athlete', 'volunteer'])('%s gets null actor_account_id', async (actorRole) => {
    if (actorRole === 'athlete') {
      mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' });
    }
    if (actorRole === 'parent') {
      mockQuery.mockResolvedValueOnce([{ athlete_id: 'ath-1' }]); // guardian_links
    }
    mockQuery.mockResolvedValueOnce([staffWrittenRow()]);

    const rows = await listShadowEvents(context({ actorRole, athleteId: actorRole === 'athlete' ? 'ath-1' : null }));

    expect(rows).toHaveLength(1);
    expect(rows[0].actor_account_id).toBeNull();
    expect(rows[0].actor_role).toBe('coach');
    expect(rows[0].payload).toEqual({ intake_case_id: 'case-1', routed_queue: 'coach_review' });
  });

  test.each<PilotRole>(['coach', 'organization_admin'])('%s still gets actor_account_id', async (actorRole) => {
    if (actorRole === 'coach') {
      answerCoachRoster([]);
    }
    mockQuery.mockResolvedValueOnce([staffWrittenRow()]);

    const rows = await listShadowEvents(context({ actorRole }));

    expect(rows[0].actor_account_id).toBe('coach-acct-secret');
  });
});

describe('actor_account_id in the telemetry feed (staff only)', () => {
  // /api/pilot/shadow/telemetry admits SHADOW_PROJECTION_READ_ROLES (every
  // organization member), so the same redaction applies. listShadowAuthorityChecks
  // is left alone: its only route admits staff roles only.
  function staffWrittenTelemetryRow() {
    return {
      shadow_telemetry_event_id: 3,
      organization_id: 'org-1',
      metric_name: 'intake.document.routed',
      actor_account_id: 'coach-acct-secret',
      actor_role: 'coach',
      dimensions: { routed_queue: 'coach_review' },
      created_at: '2026-10-06T00:00:00.000Z',
    };
  }

  test.each<PilotRole>(['parent', 'athlete', 'volunteer'])('%s gets null actor_account_id', async (actorRole) => {
    if (actorRole === 'athlete') {
      mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' });
    }
    if (actorRole === 'parent') {
      mockQuery.mockResolvedValueOnce([{ athlete_id: 'ath-1' }]); // guardian_links
    }
    mockQuery.mockResolvedValueOnce([staffWrittenTelemetryRow()]);

    const rows = await listShadowTelemetry(context({ actorRole, athleteId: actorRole === 'athlete' ? 'ath-1' : null }));

    expect(rows).toHaveLength(1);
    expect(rows[0].actor_account_id).toBeNull();
    expect(rows[0].actor_role).toBe('coach');
  });

  test.each<PilotRole>(['coach', 'organization_admin'])('%s still gets actor_account_id', async (actorRole) => {
    if (actorRole === 'coach') {
      answerCoachRoster([]);
    }
    mockQuery.mockResolvedValueOnce([staffWrittenTelemetryRow()]);

    const rows = await listShadowTelemetry(context({ actorRole }));

    expect(rows[0].actor_account_id).toBe('coach-acct-secret');
  });

  // F-184: a Library claim writes shadow.library.claim and shadow.library.search
  // under its asker as it files the question, so their actor would tell a
  // coach who asked the question the research list shows as a sentence.
  describe('Library metrics a member wrote (F-184)', () => {
    function libraryMetricRow(metric_name: string, actor_role: string | null) {
      return {
        shadow_telemetry_event_id: 4,
        organization_id: 'org-1',
        metric_name,
        actor_account_id: 'acct-asker-secret',
        actor_role,
        dimensions: { scope: 'subject', status: 'unsupported' },
        created_at: '2026-10-06T00:00:00.000Z',
      };
    }

    test.each([
      ['shadow.library.claim', 'athlete'],
      ['shadow.library.claim', 'parent'],
      ['shadow.library.search', 'volunteer'],
      ['shadow.library.search', 'athlete'],
      ['shadow.library.claim', null],
    ])('%s by %p reaches a coach with no actor', async (metric, askerRole) => {
      answerCoachRoster([]);
      mockQuery.mockResolvedValueOnce([libraryMetricRow(metric, askerRole)]);

      const rows = await listShadowTelemetry(context({ actorRole: 'coach' }));

      expect(rows[0].actor_account_id).toBeNull();
      expect(rows[0].actor_role).toBeNull();
      expect(rows[0].dimensions).toEqual({ scope: 'subject', status: 'unsupported' });
    });

    test('a coach still reads the actor on a Library metric a coach or admin wrote', async () => {
      answerCoachRoster([]);
      mockQuery.mockResolvedValueOnce([libraryMetricRow('shadow.library.claim', 'organization_admin')]);

      const rows = await listShadowTelemetry(context({ actorRole: 'coach' }));

      expect(rows[0].actor_account_id).toBe('acct-asker-secret');
      expect(rows[0].actor_role).toBe('organization_admin');
    });

    test('the organization admin reads the actor on a member\'s Library metric', async () => {
      mockQuery.mockResolvedValueOnce([libraryMetricRow('shadow.library.claim', 'athlete')]);

      const rows = await listShadowTelemetry(context({ actorRole: 'organization_admin' }));

      expect(rows[0].actor_account_id).toBe('acct-asker-secret');
      expect(rows[0].actor_role).toBe('athlete');
    });

    test('a coach still reads the actor on a metric that is not a Library question', async () => {
      answerCoachRoster([]);
      mockQuery.mockResolvedValueOnce([libraryMetricRow('shadow.chat.turn', 'athlete')]);

      const rows = await listShadowTelemetry(context({ actorRole: 'coach' }));

      expect(rows[0].actor_account_id).toBe('acct-asker-secret');
      expect(rows[0].actor_role).toBe('athlete');
    });
  });
});

describe('Library question text in the events feed (CL-A3, staff only)', () => {
  // Jason 2026-10-06, CL-A3 "Staff only": Library research questions are for
  // coaches and org admins. platform_owner is not staff and gets no
  // org-private access by default -- yet it reads unscoped rows and, through
  // roleCanViewSensitivePayload, the whole payload, and a claim-gap payload's
  // knowledge_gap quotes the question a member typed.
  const QUESTION = 'Question lacks sufficient SHADOW Library evidence: my son keeps getting headaches after sparring, is that normal?. Evidence count: 0. Distinct sources: 0.';

  function claimGapRow() {
    return {
      shadow_event_id: 7,
      organization_id: 'org-1',
      event_name: 'SHADOW_LIBRARY_CLAIM_GAP_DETECTED',
      entity_type: 'shadow_library_claim',
      entity_id: 'scoped:1759700000000',
      actor_account_id: 'acct-parent',
      actor_role: 'parent',
      payload: {
        scope: 'scoped',
        subject_id: null,
        status: 'unsupported',
        evidence_count: 0,
        confidence_level: 'none',
        distinct_source_count: 0,
        research_requirement_id: 'rr-1',
        research_requirement: 'Strengthen SHADOW Library evidence for scoped claim',
        knowledge_gap: QUESTION,
        question: 'my son keeps getting headaches after sparring, is that normal?',
      },
      created_at: '2026-10-06T00:00:00.000Z',
    };
  }

  test('platform_owner gets the claim-gap event without the question text, operational fields intact', async () => {
    mockQuery.mockResolvedValueOnce([claimGapRow()]);

    const rows = await listShadowEvents(context({ actorRole: 'platform_owner' }));

    expect(rows).toHaveLength(1);
    expect(rows[0].event_name).toBe('SHADOW_LIBRARY_CLAIM_GAP_DETECTED');
    expect(rows[0].payload).not.toHaveProperty('knowledge_gap');
    expect(rows[0].payload).not.toHaveProperty('question');
    expect(JSON.stringify(rows[0].payload)).not.toContain('headaches');
    expect(rows[0].payload).toEqual({
      scope: 'scoped',
      subject_id: null,
      status: 'unsupported',
      evidence_count: 0,
      confidence_level: 'none',
      distinct_source_count: 0,
      research_requirement_id: 'rr-1',
      research_requirement: 'Strengthen SHADOW Library evidence for scoped claim',
    });
  });

  test('platform_owner gets the allowlist on SHADOW_LIBRARY_CLAIM_SUPPORTED too', async () => {
    const row = { ...claimGapRow(), event_name: 'SHADOW_LIBRARY_CLAIM_SUPPORTED' };
    row.payload = { ...row.payload, status: 'supported', question_excerpt: 'headaches after sparring' } as typeof row.payload;
    mockQuery.mockResolvedValueOnce([row]);

    const rows = await listShadowEvents(context({ actorRole: 'platform_owner' }));

    expect(JSON.stringify(rows[0].payload)).not.toContain('headaches');
    expect(rows[0].payload.status).toBe('supported');
  });

  test('platform_owner research panel keeps the gap item but not the question', async () => {
    mockQuery.mockResolvedValueOnce([claimGapRow()]);

    const items = await getShadowResearchProjection(context({ actorRole: 'platform_owner' }));

    expect(items).toHaveLength(1);
    expect(items[0].source_event_name).toBe('SHADOW_LIBRARY_CLAIM_GAP_DETECTED');
    expect(items[0].requirement).toBe('Strengthen SHADOW Library evidence for scoped claim');
    expect(items[0].knowledge_gap).toBeNull();
  });

  // Every role, typed as a Record so a role added to PilotRole fails to compile
  // here until someone decides which side of the ruling it is on. The row is a
  // PARENT's question: since F-184 (OD-2026-10-13-018, "A: Office + asker
  // (Recommended)") a coach reads that a member asked, not the words; CL-A3's
  // "Staff only" still decides every other role, and a coach still reads a
  // question a coach or admin asked (the staff-asked block below).
  const MEMBER_QUESTION_READ: Record<PilotRole, 'whole' | 'sentence' | 'operational'> = {
    coach: 'sentence',
    organization_admin: 'whole',
    admin: 'whole',
    platform_owner: 'operational',
    staff: 'operational',
    volunteer: 'operational',
    board: 'operational',
    parent: 'operational',
    athlete: 'operational',
  };
  const OPERATIONAL_KEYS = [
    'scope',
    'subject_id',
    'status',
    'evidence_count',
    'confidence_level',
    'distinct_source_count',
    'research_requirement_id',
    'research_requirement',
  ];

  test.each(Object.entries(MEMBER_QUESTION_READ) as [PilotRole, 'whole' | 'sentence' | 'operational'][])(
    '%s: a member\'s question on a Library claim event reads as %s',
    async (actorRole, reads) => {
      // The roles whose scope is resolved by a lookup answer it first (empty):
      // a coach's roster, a parent's guardian links. The row is fed to the
      // mocked events query either way -- this pins the payload filter, not
      // the row scope above it.
      if (actorRole === 'coach' || actorRole === 'parent') {
        mockQuery.mockResolvedValueOnce([]);
      }
      mockQuery.mockResolvedValueOnce([claimGapRow()]);

      const rows = await listShadowEvents(context({ actorRole }));

      if (reads === 'whole') {
        expect(rows[0].payload.knowledge_gap).toBe(QUESTION);
        expect(rows[0].payload.question).toBeDefined();
        return;
      }
      expect(JSON.stringify(rows[0].payload)).not.toContain('headaches');
      for (const key of Object.keys(rows[0].payload)) {
        expect([...OPERATIONAL_KEYS, ...(reads === 'sentence' ? ['knowledge_gap'] : [])]).toContain(key);
      }
      if (reads === 'sentence') {
        expect(rows[0].payload.knowledge_gap).toBe(LIBRARY_QUESTION_COACH_SENTENCE);
      }
    },
  );

  // F-184: who ASKED decides, read from the event row's actor_role column, with
  // the F-054 / F-183 test (isResearchStaff): any filer outside coach,
  // organization_admin and admin, including a role this code does not know or
  // none, is a member whose words a coach does not receive.
  describe('a coach and a member-asked Library question (F-184)', () => {
    test.each(['athlete', 'parent', 'volunteer', 'staff', 'platform_owner', 'board', '', null, 'Coach', 'guardian'])(
      'asked by %p: a coach gets the operational keys and the sentence, never the words',
      async (askerRole) => {
        answerCoachRoster([]);
        const row = claimGapRow();
        row.actor_role = askerRole as string;
        // An athlete's claim is forced to their own athlete id.
        row.payload = { ...row.payload, subject_id: 'ath-asker', detail: { text: 'headaches' } } as unknown as typeof row.payload;
        mockQuery.mockResolvedValueOnce([row]);

        const rows = await listShadowEvents(context({ actorRole: 'coach' }));

        expect(JSON.stringify(rows[0])).not.toContain('headaches');
        expect(JSON.stringify(rows[0])).not.toContain('acct-parent');
        // Who asked goes with the words, as the research list's coach view
        // blanks the asker's account and role.
        expect(rows[0].actor_account_id).toBeNull();
        expect(rows[0].actor_role).toBeNull();
        // Neither the subject (the asker or their child) nor the row id that
        // ties the event to the row and to other events on the same question.
        expect(JSON.stringify(rows[0])).not.toContain('ath-asker');
        expect(rows[0].payload).toEqual({
          scope: 'scoped',
          status: 'unsupported',
          evidence_count: 0,
          confidence_level: 'none',
          distinct_source_count: 0,
          research_requirement: 'Strengthen SHADOW Library evidence for scoped claim',
          knowledge_gap: LIBRARY_QUESTION_COACH_SENTENCE,
        });
      },
    );

    test.each(['coach', 'organization_admin', 'admin'])('asked by a %s: a coach reads it whole, as before', async (askerRole) => {
      answerCoachRoster([]);
      const row = { ...claimGapRow(), actor_role: askerRole, actor_account_id: 'acct-staff' };
      mockQuery.mockResolvedValueOnce([row]);

      const rows = await listShadowEvents(context({ actorRole: 'coach' }));

      expect(rows[0].payload).toEqual(row.payload);
      expect(rows[0].actor_account_id).toBe('acct-staff');
      expect(rows[0].actor_role).toBe(askerRole);
    });

    test.each(['organization_admin', 'admin'] as const)('a %s reads a member-asked question whole, with its asker', async (actorRole) => {
      mockQuery.mockResolvedValueOnce([claimGapRow()]);

      const rows = await listShadowEvents(context({ actorRole }));

      expect(rows[0].payload).toEqual(claimGapRow().payload);
      expect(rows[0].actor_account_id).toBe('acct-parent');
      expect(rows[0].actor_role).toBe('parent');
    });

    test('a coach still reads who wrote an event that is not a Library claim', async () => {
      answerCoachRoster([]);
      mockQuery.mockResolvedValueOnce([
        { ...claimGapRow(), event_name: 'SHADOW_INTAKE_CASE_APPROVED', entity_type: 'intake_case', payload: {} },
      ]);

      const rows = await listShadowEvents(context({ actorRole: 'coach' }));

      expect(rows[0].actor_account_id).toBe('acct-parent');
      expect(rows[0].actor_role).toBe('parent');
    });

    test('a supported claim a member asked carries no gap text, and the coach gets no sentence in its place', async () => {
      answerCoachRoster([]);
      const row = { ...claimGapRow(), event_name: 'SHADOW_LIBRARY_CLAIM_SUPPORTED' };
      row.payload = { ...row.payload, status: 'supported', knowledge_gap: null } as unknown as typeof row.payload;
      mockQuery.mockResolvedValueOnce([row]);

      const rows = await listShadowEvents(context({ actorRole: 'coach' }));

      expect(rows[0].payload).not.toHaveProperty('knowledge_gap');
      expect(rows[0].payload).not.toHaveProperty('question');
      expect(rows[0].payload.status).toBe('supported');
    });

    test('the research panel shows a coach the sentence for a member-asked question', async () => {
      answerCoachRoster([]);
      mockQuery.mockResolvedValueOnce([claimGapRow()]);

      const items = await getShadowResearchProjection(context({ actorRole: 'coach' }));

      expect(items).toHaveLength(1);
      expect(items[0].requirement).toBe('Strengthen SHADOW Library evidence for scoped claim');
      expect(items[0].knowledge_gap).toBe(LIBRARY_QUESTION_COACH_SENTENCE);
      expect(JSON.stringify(items)).not.toContain('headaches');
    });

    test('an event that is not a Library claim keeps its payload for a coach, whoever wrote it', async () => {
      answerCoachRoster([]);
      mockQuery.mockResolvedValueOnce([
        { ...claimGapRow(), event_name: 'SHADOW_JOB_FAILED', entity_type: 'shadow_job', payload: { job_id: 'j-1', error: 'timeout' } },
      ]);

      const rows = await listShadowEvents(context({ actorRole: 'coach' }));

      expect(rows[0].payload).toEqual({ job_id: 'j-1', error: 'timeout' });
    });
  });

  test('platform_owner gets only operational keys on a Library claim event, so a key added later cannot carry the question', async () => {
    const row = claimGapRow();
    row.payload = { ...row.payload, question_excerpt: 'headaches after sparring', detail: { text: 'headaches' } } as typeof row.payload;
    mockQuery.mockResolvedValueOnce([row]);

    const rows = await listShadowEvents(context({ actorRole: 'platform_owner' }));

    expect(JSON.stringify(rows[0].payload)).not.toContain('headaches');
  });

  test('platform_owner keeps the full payload of non-Library events (operational visibility unchanged)', async () => {
    mockQuery.mockResolvedValueOnce([
      { ...claimGapRow(), event_name: 'SHADOW_JOB_FAILED', entity_type: 'shadow_job', payload: { job_id: 'j-1', error: 'timeout' } },
    ]);

    const rows = await listShadowEvents(context({ actorRole: 'platform_owner' }));

    expect(rows[0].payload).toEqual({ job_id: 'j-1', error: 'timeout' });
  });

});

describe('getShadowResearchProjection event-name filter', () => {
  function eventRow(overrides: Partial<{
    shadow_event_id: number;
    event_name: string;
    payload: Record<string, unknown>;
  }>) {
    return {
      shadow_event_id: 1,
      organization_id: 'org-1',
      event_name: 'SHADOW_RESEARCH_NOTE',
      entity_type: 'shadow_library_claim',
      entity_id: 'e-1',
      actor_account_id: 'acct-1',
      actor_role: 'coach',
      payload: {},
      created_at: '2026-08-17T00:00:00.000Z',
      ...overrides,
    };
  }

  test('a Library Q&A knowledge gap (SHADOW_LIBRARY_CLAIM_GAP_DETECTED) is included with its requirement/gap text', async () => {
    answerCoachRoster([]);
    mockQuery.mockResolvedValueOnce([
      eventRow({
        shadow_event_id: 42,
        event_name: 'SHADOW_LIBRARY_CLAIM_GAP_DETECTED',
        payload: {
          research_requirement: 'Strengthen SHADOW Library evidence for scoped claim',
          knowledge_gap: 'Question lacks sufficient SHADOW Library evidence: what is optimal jab cadence?',
        },
      }),
    ]);

    const items = await getShadowResearchProjection(context({}));

    expect(items).toHaveLength(1);
    expect(items[0].source_event_name).toBe('SHADOW_LIBRARY_CLAIM_GAP_DETECTED');
    expect(items[0].knowledge_gap).toBe('Question lacks sufficient SHADOW Library evidence: what is optimal jab cadence?');
  });

  test('an unrelated event with no INTAKE/EVIDENCE/RESEARCH/UPLOAD/GAP token is excluded', async () => {
    answerCoachRoster([]);
    mockQuery.mockResolvedValueOnce([eventRow({ event_name: 'SHADOW_LIBRARY_CLAIM_SUPPORTED' })]);

    const items = await getShadowResearchProjection(context({}));

    expect(items).toHaveLength(0);
  });

  test('a research-panel read by a coach carries the same athlete boundary as the feed under it', async () => {
    // getShadowResearchProjection / getShadowKnowledgeProjection /
    // getShadowObservationProjection / getShadowEventTimeline all read through
    // listShadowEvents, so the boundary must not be re-derivable per panel.
    answerCoachRoster(['ath-mine']);
    mockQuery.mockResolvedValueOnce([]);

    await getShadowResearchProjection(context({ actorRole: 'coach' }));

    expect(mockQuery.mock.calls[1][1][8]).toEqual(['ath-mine']);
    expect(mockQuery.mock.calls[1][1][9]).toBe(true);
  });
});

describe('listShadowAuthorityChecks athlete scoping', () => {
  /**
   * This reader had no scope predicate and no test at all, which is the pair
   * that let it survive: #569 mirrored the athlete access contract across the
   * read models and did not reach it, and nothing failed to say so.
   *
   * It matters because assertShadowAuthority persists its caller's metadata
   * verbatim, and two callers put an athlete id in it -- the medical-status
   * route writes { athlete_id, status, expires_at } on every clearance change,
   * and intake domain-upsert writes { athlete_id } for entity types including
   * `medical`. The sanitizer was no help: every role this route admits is
   * inside roleCanViewSensitivePayload, so the redacting branch never ran.
   */

  test('platform owner reaches no athlete-tied authority row, mirroring its refusal everywhere else', async () => {
    // SHADOW_PHI_ROLES excludes platform_owner deliberately -- "the platform
    // owner tier has no legitimate need for it" -- so the medical-status route
    // answers Omega 403. Before the scope predicate existed it could read the
    // same clearance out of the ledger instead.
    mockQuery.mockResolvedValueOnce([]);
    await listShadowAuthorityChecks(context({ actorRole: 'platform_owner' }));

    const params = mockQuery.mock.calls[0][1];
    expect(params[7]).toEqual([]);
    expect(params[8]).toBe(true);
  });

  test('a coach is scoped to their own roster, not every athlete in the organization', async () => {
    answerCoachRoster(['ath-mine']);
    mockQuery.mockResolvedValueOnce([]);

    await listShadowAuthorityChecks(context({ actorRole: 'coach', actorAccountId: 'coach-1' }));

    const params = mockQuery.mock.calls[1][1];
    expect(params[7]).toEqual(['ath-mine']);
    expect(params[8]).toBe(true);
  });

  test('an organization admin remains unrestricted', async () => {
    mockQuery.mockResolvedValueOnce([]);
    await listShadowAuthorityChecks(context({ actorRole: 'organization_admin' }));

    const params = mockQuery.mock.calls[0][1];
    expect(params[7]).toBeNull();
    expect(params[8]).toBe(true);
  });

  test('the boundary keeps the athlete list and the athlete-free rows as separate disjuncts', async () => {
    // Most authority rows name no athlete -- every upload, every review action,
    // and every refusal recorded before assertShadowAuthority throws. Scoping on
    // the first disjunct alone would empty the governance console for the coaches
    // and admins it exists for, which is the regression #569 measured on the
    // sibling readers.
    mockQuery.mockResolvedValueOnce([]);
    await listShadowAuthorityChecks(context({ actorRole: 'platform_owner' }));

    const sql = sqlOf(0);
    expect(sql).toContain("$8::text[] is null or metadata->>'athlete_id' = any($8::text[])");
    expect(sql).toContain("$9::boolean");
  });

  test('treats a row as athlete-free only when no metadata key names an athlete', async () => {
    // Stricter than an athlete_id-is-null test on purpose: a blob naming an
    // athlete through entity_type/entity_id or owner_entity_id is athlete-tied
    // whether or not it also carries athlete_id, and the athlete-free disjunct
    // would hand it straight back to the roles the first disjunct excluded.
    mockQuery.mockResolvedValueOnce([]);
    await listShadowAuthorityChecks(context({ actorRole: 'platform_owner' }));

    const sql = sqlOf(0);
    expect(sql).toContain("metadata->>'entity_id' = any($8::text[])");
    expect(sql).toContain("metadata->>'owner_entity_id' = any($8::text[])");
    expect(sql).toContain(
      "or ( $9::boolean and metadata->>'athlete_id' is null and metadata->>'owner_entity_id' is null and metadata->>'entity_type' is distinct from 'athlete' )",
    );
  });
});

describe('getShadowKnowledgeProjection stream placement', () => {
  function intakeEvent(eventName: string) {
    return {
      shadow_event_id: 1,
      organization_id: 'org-1',
      event_name: eventName,
      entity_type: 'intake_case',
      entity_id: 'case-1',
      actor_account_id: 'acct-1',
      actor_role: 'coach',
      payload: {},
      created_at: '2026-08-17T00:00:00.000Z',
    };
  }

  // A reviewer approving or promoting an intake case accepts the observation;
  // nothing has validated it as a lesson. It used to be filed under
  // 'Validated Lesson' on its review state alone, a label every member read.
  test.each([
    ['SHADOW_INTAKE_CASE_APPROVED', 'approved'],
    ['SHADOW_INTAKE_CASE_PROMOTED', 'promoted'],
  ])('%s stays an Observation, carrying its review outcome as %s', async (eventName, reviewState) => {
    answerCoachRoster([]);
    mockQuery.mockResolvedValueOnce([intakeEvent(eventName)]);

    const items = await getShadowKnowledgeProjection(context({}));

    expect(items).toHaveLength(1);
    expect(items[0].type).toBe('Observation');
    expect(items[0].review_state).toBe(reviewState);
  });

  // Nor in Pattern or Finding: those were filed by spelling, an event whose
  // name contained the word (contract D1). Only the pattern evaluators may
  // fill them.
  test('nothing an event name can say puts it in the Pattern, Finding or Validated Lesson stream', async () => {
    answerCoachRoster([]);
    mockQuery.mockResolvedValueOnce([
      intakeEvent('SHADOW_INTAKE_CASE_APPROVED'),
      intakeEvent('SHADOW_INTAKE_CASE_PROMOTED'),
      intakeEvent('SHADOW_INTAKE_CASE_PENDING'),
      intakeEvent('SHADOW_PATTERN_DETECTED'),
      intakeEvent('SHADOW_FINDING_RECORDED'),
    ]);

    const items = await getShadowKnowledgeProjection(context({}));

    expect(items.map((item) => item.type)).toEqual([
      'Observation', 'Observation', 'Observation', 'Observation', 'Observation',
    ]);
  });
});

// Audit CL-C24. limit and offset arrive from a JSON body and were clamped but
// not rounded, so 2.5 reached Postgres as a bigint bind and the caller got a
// 500. Every number bound into these reads must be a whole number.
describe('paging values are whole numbers before they reach SQL (CL-C24)', () => {
  const readers: Array<[string, (filters: { limit?: number; offset?: number }) => Promise<unknown>]> = [
    ['listShadowEvents', (filters) => listShadowEvents(context({ actorRole: 'organization_admin' }), filters)],
    ['listShadowTelemetry', (filters) => listShadowTelemetry(context({ actorRole: 'organization_admin' }), filters)],
    ['listShadowAuthorityChecks', (filters) => listShadowAuthorityChecks(context({ actorRole: 'organization_admin' }), filters)],
    ['getShadowReviewProjection', (filters) => getShadowReviewProjection(context({ actorRole: 'organization_admin' }), filters)],
  ];

  test.each(readers)('%s floors a fractional limit and offset', async (_name, read) => {
    mockQuery.mockResolvedValue([]);
    mockQueryOne.mockResolvedValue({ total: 0 });

    await read({ limit: 2.5, offset: 1.5 });

    const numbers = (mockQuery.mock.calls[0][1] as unknown[]).filter((value) => typeof value === 'number');
    expect(numbers).toEqual(expect.arrayContaining([2, 1]));
    expect(numbers.every((value) => Number.isInteger(value))).toBe(true);
  });

  test.each(readers)('%s still reads at least one row for a limit under 1', async (_name, read) => {
    mockQuery.mockResolvedValue([]);
    mockQueryOne.mockResolvedValue({ total: 0 });

    await read({ limit: 0.4, offset: 0.9 });

    const numbers = (mockQuery.mock.calls[0][1] as unknown[]).filter((value) => typeof value === 'number');
    expect(numbers).toEqual(expect.arrayContaining([1, 0]));
    expect(numbers.every((value) => Number.isInteger(value))).toBe(true);
  });
});

/*
 * #1558 item two: A FILTER MUST NOT CONFIRM WHAT THE ANSWER WITHHOLDS.
 *
 * The feed matches a caller's entity_id and correlation_id exactly. With the
 * id withheld from the row but still matched on, a guardian could post a
 * guessed `par-<address>:<child>` and learn from whether rows came back that
 * the address is the other guardian's login. shadowEventAthleteScope.pg.test.ts
 * runs that against real rows; these pin the statement and its parameter.
 */
describe('a caller\'s id filter matches only what that reader is sent', () => {
  afterEach(() => {
    mockQuery.mockReset();
  });

  const NAMED_TYPES = ['athlete', 'intake_case', 'intake_document', 'shadow_intake'];
  const flat = (table: string) => {
    const call = mockQuery.mock.calls.find(([sql]) => String(sql).includes(`from pilot.${table}`));
    return {
      sql: String(call?.[0]).replace(/--[^\n]*/g, ' ').replace(/\s+/g, ' ').trim(),
      params: (call?.[1] ?? []) as unknown[],
    };
  };

  test('the events statement ties both id matches to the named types and keeps correlation_id for staff', async () => {
    mockQuery.mockImplementation(() => Promise.resolve([]));
    await listShadowEvents(context({ actorRole: 'parent' }), { entityId: 'par-guess:ath-1', correlationId: 'par-guess:ath-1' });

    const { sql } = flat('shadow_events');
    expect(sql).toContain('and ($3::text is null or (entity_id = $3 and ($14::text[] is null or entity_type = any($14::text[]))))');
    expect(sql).toContain(
      "and ( $6::text is null or (entity_id = $6 and ($14::text[] is null or entity_type = any($14::text[]))) "
      + "or payload->>'intake_case_id' = $6 or payload->>'intake_document_id' = $6 "
      + "or ($14::text[] is null and payload->>'correlation_id' = $6) )",
    );
  });

  test.each(['parent', 'athlete', 'volunteer', 'staff', 'board'] as const)('events: a %s may match an id only on the four named types', async (actorRole) => {
    mockQuery.mockImplementation(() => Promise.resolve([]));
    await listShadowEvents(context({ actorRole }), { entityId: 'x' });

    const { params } = flat('shadow_events');
    expect(params).toHaveLength(17);
    expect(params[13]).toEqual(NAMED_TYPES);
  });

  test.each(['coach', 'organization_admin', 'admin', 'platform_owner'] as const)('events: a %s matches any id, as before', async (actorRole) => {
    mockQuery.mockImplementation(() => Promise.resolve([]));
    await listShadowEvents(context({ actorRole }), { entityId: 'x' });

    expect(flat('shadow_events').params[13]).toBeNull();
  });

  test('the telemetry statement matches a non-staff reader on entity_id of a named type only', async () => {
    mockQuery.mockImplementation(() => Promise.resolve([]));
    await listShadowTelemetry(context({ actorRole: 'parent' }), { correlationId: 'par-guess:ath-1' });

    const { sql, params } = flat('shadow_telemetry_events');
    expect(sql).toContain(
      "and ( $4::text is null or ($9::text[] is null and dimensions->>'intake_case_id' = $4) "
      + "or ($9::text[] is null and dimensions->>'intake_document_id' = $4) "
      + "or (dimensions->>'entity_id' = $4 and ($9::text[] is null or dimensions->>'entity_type' = any($9::text[]))) "
      + "or ($9::text[] is null and dimensions->>'correlation_id' = $4) )",
    );
    expect(params).toHaveLength(12);
    expect(params[8]).toEqual(NAMED_TYPES);
  });

  test.each(['coach', 'organization_admin', 'platform_owner'] as const)('telemetry: a %s matches any key, as before', async (actorRole) => {
    mockQuery.mockImplementation(() => Promise.resolve([]));
    await listShadowTelemetry(context({ actorRole }), { correlationId: 'x' });

    expect(flat('shadow_telemetry_events').params[8]).toBeNull();
  });
});

/*
 * #1558 item two: WHICH LINES A FAMILY READER IS SENT AT ALL.
 *
 * A parent's barrier report is a row ABOUT the child, so the athlete scope
 * alone handed it to the child and to the other guardian. The mirrored audit
 * rows an athlete or parent may read are now a named list, and the intake
 * "a record was saved" lines are not sent to them at all (Jason, Q-2: "B: Hide
 * all of them (Recommended)"). shadowEventAthleteScope.pg.test.ts shows the
 * rows; these pin the statement, the parameters and the lists.
 */
describe('which lines a family reader is sent', () => {
  afterEach(() => {
    mockQuery.mockReset();
  });

  const callFor = (table: string) => {
    const call = mockQuery.mock.calls.find(([sql]) => String(sql).includes(`from pilot.${table}`));
    return {
      sql: String(call?.[0]).replace(/--[^\n]*/g, ' ').replace(/\s+/g, ' ').trim(),
      params: (call?.[1] ?? []) as unknown[],
    };
  };

  test('the events statement holds a family reader to the family list and drops the hidden event names', async () => {
    mockQuery.mockImplementation(() => Promise.resolve([]));
    await listShadowEvents(context({ actorRole: 'parent' }));

    const { sql, params } = callFor('shadow_events');
    expect(sql).toContain(
      "<> 'SHADOW_AUDIT_' or ($11::text = 'own' and e.entity_type = any($15::text[])) "
      + "or ($11::text = 'admin' and left(e.entity_type, length($13::text)) <> $13::text) "
      + "or ($11::text = 'coach' and e.entity_type = any($12::text[])) ) "
      + "and ($11::text <> 'own' or e.event_name <> all($16::text[])) "
      + "and ($11::text <> 'own' or (actor_role is distinct from 'parent' or actor_account_id = $17))",
    );
    // No bare "own reads every mirror" disjunct is left.
    expect(sql).not.toContain("or $11::text = 'own'");
    expect(params[10]).toBe('own');
    expect(params[14]).toEqual([...FAMILY_ALLOWED_AUDIT_ENTITY_TYPES]);
    expect(params[15]).toEqual(['SHADOW_INTAKE_DOMAIN_UPSERTED']);
    // A row a guardian wrote is compared with the READER's own account.
    expect(params[16]).toBe('acct-1');
  });

  test.each([
    ['parent', 'own'], ['athlete', 'own'], ['coach', 'coach'], ['organization_admin', 'admin'], ['admin', 'admin'],
    ['volunteer', 'none'], ['staff', 'none'], ['board', 'none'], ['platform_owner', 'none'],
  ] as const)('a %s reads the feed with reach %s', async (actorRole, reach) => {
    mockQuery.mockImplementation(() => Promise.resolve([]));
    await listShadowEvents(context({ actorRole }));

    expect(callFor('shadow_events').params[10]).toBe(reach);
  });

  test('the telemetry statement drops the hidden metric names for a family reader only', async () => {
    mockQuery.mockImplementation(() => Promise.resolve([]));
    await listShadowTelemetry(context({ actorRole: 'parent' }));

    const { sql, params } = callFor('shadow_telemetry_events');
    expect(sql).toContain(
      'and ($10::boolean is not true or metric_name <> all($11::text[])) '
      + "and ($10::boolean is not true or (actor_role is distinct from 'parent' or actor_account_id = $12))",
    );
    expect(params[9]).toBe(true);
    expect(params[10]).toEqual(['shadow.intake.domain_upsert']);
    expect(params[11]).toBe('acct-1');
  });

  test.each(['coach', 'organization_admin', 'admin', 'platform_owner', 'volunteer', 'staff'] as const)(
    'telemetry: a %s is not a family reader, so no metric is dropped for them',
    async (actorRole) => {
      mockQuery.mockImplementation(() => Promise.resolve([]));
      await listShadowTelemetry(context({ actorRole }));

      expect(callFor('shadow_telemetry_events').params[9]).toBe(false);
    },
  );

  /* THE PINS. Each list is a decision; changing one has to change this test. */
  test('the hidden lines are exactly the intake "a record was saved" event and metric', () => {
    expect([...FAMILY_HIDDEN_EVENT_NAMES]).toEqual(['SHADOW_INTAKE_DOMAIN_UPSERTED']);
    expect([...FAMILY_HIDDEN_METRIC_NAMES]).toEqual(['shadow.intake.domain_upsert']);
  });

  // Jason, 2026-10-13, Q-1 on #1558: "A". Empty = an athlete or parent reads
  // no SHADOW_AUDIT_* row. A type added to auditReadAllowlist.ts has to change
  // this line, and the test below still has to hold.
  test('the family audit list is what the owner ruled: empty', () => {
    expect([...FAMILY_ALLOWED_AUDIT_ENTITY_TYPES].sort()).toEqual([]);
  });

  test('whatever the family audit list holds, it never holds a guardian, account, consent, intake or staff-conduct type', () => {
    const NEVER = [
      'account', 'guardian', 'guardian_link', 'guardian_media_consent', 'parent', 'parent_barrier_report',
      'parent_observation', 'intake_case', 'intake_document', 'safety_flag', 'training_hold', 'behavior_standard',
      'coach_note', 'coach_review', 'coach_coverage', 'session_staff_note', 'person_clearance', 'payment_account',
      'board_seat', 'organization_membership',
    ];
    for (const type of NEVER) {
      expect(FAMILY_ALLOWED_AUDIT_ENTITY_TYPES.has(type)).toBe(false);
    }
    // And nothing a coach may not read either: the family list is never wider.
    for (const type of FAMILY_ALLOWED_AUDIT_ENTITY_TYPES) {
      expect(COACH_ALLOWED_AUDIT_ENTITY_TYPES.has(type)).toBe(true);
    }
  });
});

/*
 * SHADOW-1 17F-F6 (Jason, 2026-12-10: "A: Yes, accepted only (Recommended)"):
 * the athlete sees, in "What SHADOW noticed", the Film Study observations a
 * coach accepted about them, and nothing unaccepted. OVERWATCH Q1 A (#2561):
 * consent governs the media, not this text.
 */
describe('the athlete\'s own accepted Film Study observations in the observation feed (17F-F6)', () => {
  const FILM_TABLE = 'pilot.shadow_film_study_proposals';

  function acceptedRow(overrides: Record<string, unknown> = {}) {
    return {
      proposal_id: 'prop-1',
      organization_id: 'org-1',
      athlete_id: 'ath-1',
      video_session_id: 'video-9',
      origin: 'model_proposed',
      review_state: 'accepted',
      observation_text: 'Hands drop after the jab.',
      corrected_observation_text: null,
      evidence_id: 'evidence-3',
      model_deployment: 'vision-deploy-2',
      frames_analyzed: 40,
      reported_by_account_id: null,
      reviewed_by_account_id: 'coach-acct-5',
      reviewed_by_role: 'coach',
      reviewed_at: '2026-12-01T10:00:00.000Z',
      created_at: '2026-11-30T10:00:00.000Z',
      updated_at: '2026-12-01T10:00:00.000Z',
      ...overrides,
    };
  }

  function signInRow(id: number, createdAt: string) {
    return {
      shadow_event_id: id,
      organization_id: 'org-1',
      event_name: 'SHADOW_AUDIT_LOGIN_ACCOUNT',
      entity_type: 'athlete',
      entity_id: 'ath-1',
      actor_account_id: 'acct-1',
      actor_role: 'athlete',
      payload: {},
      created_at: createdAt,
    };
  }

  /** Answers by table, so the test does not depend on the order of reads. */
  function answer(options: { film?: unknown[] | Error; events?: unknown[]; live?: boolean } = {}) {
    mockQueryOne.mockImplementation(async (sql: string) =>
      String(sql).includes('pilot.athletes') ? (options.live === false ? null : { athlete_id: 'ath-1' }) : null,
    );
    mockQuery.mockImplementation(async (sql: string) => {
      const text = String(sql);
      if (text.includes(FILM_TABLE)) {
        if (options.film instanceof Error) throw options.film;
        return options.film ?? [];
      }
      if (text.includes('pilot.shadow_events')) return options.events ?? [];
      return [];
    });
  }

  /** The athlete's openable videos: what video_sessions answers, by id. */
  function answerWithVideos(openable: string[], film: unknown[]) {
    answer({ film });
    const base = mockQuery.getMockImplementation()!;
    mockQuery.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (String(sql).includes('pilot.video_sessions')) {
        return openable.map((video_session_id) => ({ video_session_id }));
      }
      return base(sql, params);
    });
  }

  function videoReads() {
    return mockQuery.mock.calls.filter(([sql]) => String(sql).includes('pilot.video_sessions'));
  }

  function filmReads() {
    return mockQuery.mock.calls.filter(([sql]) => String(sql).includes(FILM_TABLE));
  }

  afterEach(() => {
    mockQuery.mockReset();
    mockQueryOne.mockReset();
  });

  test('an athlete sees their own accepted observation, as approved, with nothing else of the row', async () => {
    answer({ film: [acceptedRow()] });

    const items = await getShadowObservationProjection(context({ actorRole: 'athlete', athleteId: 'ath-1' }), { limit: 30 });

    const film = items.filter((item) => item.source === 'film_study');
    expect(film).toEqual([{
      id: 'film-study-prop-1',
      source: 'film_study',
      label: 'Hands drop after the jab.',
      entity_type: null,
      entity_id: null,
      review_state: 'approved',
      created_at: '2026-12-01T10:00:00.000Z',
      video_session_id: null,
    }]);
    const wire = JSON.stringify(film);
    for (const hidden of ['coach-acct-5', 'vision-deploy-2', 'video-9', 'evidence-3', 'model_proposed']) {
      expect(wire).not.toContain(hidden);
    }
  });

  test('a note on a video of the athlete\'s own gets the id (23C-F3)', async () => {
    answerWithVideos(['video-9'], [acceptedRow()]);

    const items = await getShadowObservationProjection(context({ actorRole: 'athlete', athleteId: 'ath-1' }));

    expect(items.filter((item) => item.source === 'film_study')[0]?.video_session_id).toBe('video-9');
    // The video read is the list route's rule: own athlete, ready, Film Study
    // media only, untagged, in the session's organization.
    const [sql, params] = videoReads()[0]!;
    const text = String(sql).replace(/\s+/g, ' ');
    expect(text).toContain('organization_id = $1');
    expect(text).toContain('athlete_id = $2');
    expect(text).toContain("status = 'ready'");
    expect(text).toContain('capture_take_id is null');
    expect(text).toContain('untagged');
    expect(params).toEqual(['org-1', 'ath-1', ['video-9']]);
  });

  test('a note on a video the athlete cannot open gets null: not theirs, not ready, tagged or Teach Shadow (the read returns no row), or consent withdrawn (23C-F3)', async () => {
    // Another athlete's video, an unready one, a tagged staff-only clip and a
    // capture take are all filtered by the video read, which returns nothing.
    answerWithVideos([], [acceptedRow(), acceptedRow({ proposal_id: 'prop-2', video_session_id: 'video-other' })]);
    const none = await getShadowObservationProjection(context({ actorRole: 'athlete', athleteId: 'ath-1' }));
    expect(none.filter((item) => item.source === 'film_study').map((item) => item.video_session_id)).toEqual([null, null]);

    // Consent withdrawn or photo-only: the video is theirs and ready, but the
    // playback consent check refuses.
    answerWithVideos(['video-9'], [acceptedRow()]);
    (assertConsentCoversVideo as jest.Mock).mockRejectedValueOnce(new Error('Blocked: withdrawn'));
    const withdrawn = await getShadowObservationProjection(context({ actorRole: 'athlete', athleteId: 'ath-1' }));
    const film = withdrawn.filter((item) => item.source === 'film_study');
    expect(film).toHaveLength(1);
    expect(film[0]?.video_session_id).toBeNull();
    expect(film[0]?.label).toBe('Hands drop after the jab.');
  });

  test('two notes on one video both get its id; with several videos only the openable one is set; a fault in the video read gives null, not a failed feed (23C-F3)', async () => {
    answerWithVideos(['video-9'], [
      acceptedRow(),
      acceptedRow({ proposal_id: 'prop-2' }),
      acceptedRow({ proposal_id: 'prop-3', video_session_id: 'video-tagged' }),
    ]);
    const items = await getShadowObservationProjection(context({ actorRole: 'athlete', athleteId: 'ath-1' }));
    const ids = Object.fromEntries(items.filter((i) => i.source === 'film_study').map((i) => [i.id, i.video_session_id]));
    expect(ids).toEqual({ 'film-study-prop-1': 'video-9', 'film-study-prop-2': 'video-9', 'film-study-prop-3': null });
    expect(videoReads()[0]![1]).toEqual(['org-1', 'ath-1', ['video-9', 'video-tagged']]);

    answer({ film: [acceptedRow()] });
    const base = mockQuery.getMockImplementation()!;
    mockQuery.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (String(sql).includes('pilot.video_sessions')) throw new Error('db down');
      return base(sql, params);
    });
    const faulted = await getShadowObservationProjection(context({ actorRole: 'athlete', athleteId: 'ath-1' }));
    expect(faulted.filter((i) => i.source === 'film_study').map((i) => i.video_session_id)).toEqual([null]);
  });

  test('the response carries no other video field (23C-F3)', async () => {
    answerWithVideos(['video-9'], [acceptedRow()]);

    const items = await getShadowObservationProjection(context({ actorRole: 'athlete', athleteId: 'ath-1' }));

    const film = items.filter((item) => item.source === 'film_study');
    expect(Object.keys(film[0]!).sort()).toEqual([
      'created_at', 'entity_id', 'entity_type', 'id', 'label', 'review_state', 'source', 'video_session_id',
    ]);
    const wire = JSON.stringify(film);
    for (const hidden of ['evidence-3', 'coach-acct-5', 'vision-deploy-2', 'model_proposed']) {
      expect(wire).not.toContain(hidden);
    }
  });

  test('the read is accepted only, for this athlete, in the session\'s organization', async () => {
    answer({ film: [] });

    await getShadowObservationProjection(context({ actorRole: 'athlete', athleteId: 'ath-1', organizationId: 'org-1' }));

    expect(filmReads()).toHaveLength(1);
    const [sql, params] = filmReads()[0]!;
    const text = String(sql).replace(/\s+/g, ' ');
    expect(text).toContain("review_state = 'accepted'");
    expect(text).toContain('organization_id = $1');
    expect(text).toContain('athlete_id = $2');
    // The last is the videos with an open pose draft, whose notes are held (openDraftVideos.ts): none here.
    expect(params).toEqual(['org-1', 'ath-1', []]);
  });

  test('a corrected-then-accepted observation shows the coach\'s wording, not the model\'s', async () => {
    answer({ film: [acceptedRow({ observation_text: 'Model said: no guard.', corrected_observation_text: 'Guard drops on the second jab.' })] });

    const items = await getShadowObservationProjection(context({ actorRole: 'athlete', athleteId: 'ath-1' }));

    const film = items.filter((item) => item.source === 'film_study');
    expect(film.map((item) => item.label)).toEqual(['Guard drops on the second jab.']);
    expect(JSON.stringify(items)).not.toContain('Model said');
  });

  test('a deleted athlete, or an athlete session with no athlete id, reads no Film Study row', async () => {
    answer({ film: [acceptedRow()], live: false });
    expect((await getShadowObservationProjection(context({ actorRole: 'athlete', athleteId: 'ath-1' }))).filter((item) => item.source === 'film_study')).toEqual([]);
    expect(filmReads()).toHaveLength(0);

    mockQuery.mockClear();
    answer({ film: [acceptedRow()] });
    expect((await getShadowObservationProjection(context({ actorRole: 'athlete', athleteId: null }))).filter((item) => item.source === 'film_study')).toEqual([]);
    expect(filmReads()).toHaveLength(0);
  });

  test.each<PilotRole>(['parent', 'coach', 'organization_admin', 'admin', 'volunteer', 'staff', 'board', 'platform_owner'])(
    'a %s gets no Film Study item and no Film Study read',
    async (role) => {
      answer({ film: [acceptedRow()] });

      const items = await getShadowObservationProjection(context({ actorRole: role, athleteId: 'ath-1' }));

      expect(items.filter((item) => item.source === 'film_study')).toEqual([]);
      expect(filmReads()).toHaveLength(0);
    },
  );

  test('newer sign-in rows do not push an accepted observation off the list', async () => {
    const events = Array.from({ length: 15 }, (_, i) => signInRow(i + 1, `2026-12-10T0${Math.floor(i / 10)}:${String(i % 10).padStart(2, '0')}:00.000Z`));
    answer({ film: [acceptedRow()], events });

    const items = await getShadowObservationProjection(context({ actorRole: 'athlete', athleteId: 'ath-1' }), { limit: 2 });

    expect(items.filter((item) => item.source === 'event')).toHaveLength(2);
    expect(items.some((item) => item.id === 'film-study-prop-1')).toBe(true);
    // Newest first across the merged list.
    const times = items.map((item) => new Date(item.created_at).getTime());
    expect([...times].sort((a, b) => b - a)).toEqual(times);
  });

  test('consent governs the media, not this text: the feed consults no consent row (OVERWATCH Q1 A, #2561)', async () => {
    // Withdrawal stops playback in the video route (videoPlaybackConsent.ts);
    // the accepted note is the athlete's own record and is read the same way
    // whatever the guardian's media consent says.
    answer({ film: [acceptedRow()] });

    const items = await getShadowObservationProjection(context({ actorRole: 'athlete', athleteId: 'ath-1' }));

    expect(items.some((item) => item.id === 'film-study-prop-1')).toBe(true);
    const sql = [...mockQuery.mock.calls, ...mockQueryOne.mock.calls].map(([text]) => String(text)).join('\n');
    expect(sql).not.toMatch(/consent/i);
  });

  test('the feed\'s filters keep their meaning: first page only, none when narrowed to an id, created_after by acceptance time', async () => {
    const athlete = context({ actorRole: 'athlete', athleteId: 'ath-1' });
    const film = <T extends { source: string }>(items: T[]) => items.filter((item) => item.source === 'film_study');

    answer({ film: [acceptedRow()] });
    expect(film(await getShadowObservationProjection(athlete, { offset: 30 }))).toEqual([]);
    for (const narrowed of [{ correlationId: 'corr-1' }, { entityType: 'athlete' }, { entityId: 'ath-1' }, { eventName: 'X' }]) {
      expect(film(await getShadowObservationProjection(athlete, narrowed))).toEqual([]);
    }
    expect(filmReads()).toHaveLength(0);

    answer({ film: [acceptedRow({ proposal_id: 'old', reviewed_at: '2026-11-01T00:00:00.000Z' }), acceptedRow({ proposal_id: 'new', reviewed_at: '2026-12-05T00:00:00.000Z' })] });
    const after = film(await getShadowObservationProjection(athlete, { createdAfter: '2026-12-01T00:00:00.000Z' }));
    expect(after.map((item) => item.id)).toEqual(['film-study-new']);
  });

  test('a failed Film Study read fails the feed rather than reading as nothing noticed', async () => {
    answer({ film: new Error('relation does not exist') });

    await expect(getShadowObservationProjection(context({ actorRole: 'athlete', athleteId: 'ath-1' }))).rejects.toThrow('relation does not exist');
  });
});
