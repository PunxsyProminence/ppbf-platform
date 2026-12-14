function fakeClient() {
  return { query: jest.fn().mockResolvedValue({ rows: [] }) };
}

let currentClient: ReturnType<typeof fakeClient>;

jest.mock('./db', () => ({
  query: jest.fn(async () => []),
  queryOne: jest.fn(async () => null),
  withTransaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => fn(currentClient)),
}));

import {
  COMPLIANCE_VIOLATION_OPEN_STATUSES,
  countOpenViolationsByAthlete,
  createComplianceViolation,
  escalateViolation,
  getComplianceRulesByCategory,
  getOrganizationViolations,
  getOrganizationViolationSummary,
  listFilmStudyProposalEscalations,
  transitionComplianceViolation,
} from './compliance';
import { query, queryOne } from './db';
import { jsonError } from './http';

const mockQuery = query as jest.Mock;
const mockQueryOne = queryOne as jest.Mock;

beforeEach(() => {
  currentClient = fakeClient();
});

afterEach(() => {
  jest.clearAllMocks();
});

describe('escalateViolation', () => {
  test('claims the violation first, then files the escalation, in one transaction', async () => {
    currentClient.query.mockResolvedValue({ rows: [{ violation_id: 'v1' }] });

    await escalateViolation({
      organizationId: 'org-1',
      violationId: 'v1',
      escalatedByAccountId: 'acct-1',
      escalatedToRole: 'board',
      escalationReason: 'Repeat safety violation',
    });

    // Both writes go through the transaction client. The guarded UPDATE runs
    // FIRST: a violation the org-scoped CAS never matched must not acquire
    // an escalation row.
    expect(mockQuery).not.toHaveBeenCalled();
    expect(currentClient.query).toHaveBeenCalledTimes(2);

    const [updateSql, updateParams] = currentClient.query.mock.calls[0];
    expect(updateSql).toContain('update pilot.compliance_violations');
    expect(updateSql).toContain("status in ('new', 'acknowledged')");
    expect(updateParams).toEqual(['v1', 'org-1']);

    expect(currentClient.query.mock.calls[1][0]).toContain('insert into pilot.violation_escalations');
  });

  test('a stale, foreign, or missing violation aborts before any escalation row exists', async () => {
    // A violation already resolved or dismissed, a violation_id from another
    // organization, and a typo'd id all arrive identically: zero matched
    // rows. The throw rolls the transaction back, so re-escalating a closed
    // violation by stale click is structurally impossible.
    currentClient.query.mockResolvedValue({ rows: [] });

    await expect(
      escalateViolation({
        organizationId: 'org-1',
        violationId: 'v-resolved',
        escalatedByAccountId: 'acct-1',
        escalatedToRole: 'board',
        escalationReason: 'stale click',
      }),
    ).rejects.toThrow('not in an escalatable state');

    expect(
      currentClient.query.mock.calls.filter(([sql]) => sql.includes('violation_escalations')),
    ).toHaveLength(0);
  });
});

// The lifecycle the status vocabulary declares, made reachable. These pins
// are what fail if someone widens a source-state set, drops the organization
// from a predicate, or lets 'resolved' leave an escalation reading
// in_progress.
describe('transitionComplianceViolation', () => {
  test('acknowledge is a CAS out of new only, org-scoped, touching nothing else', async () => {
    currentClient.query.mockResolvedValue({ rows: [{ violation_id: 'v1', status: 'acknowledged' }] });

    const applied = await transitionComplianceViolation({
      organizationId: 'org-1',
      violationId: 'v1',
      transition: 'acknowledge',
    });

    expect(applied).toBe(true);
    const [sql, params] = currentClient.query.mock.calls[0];
    expect(sql).toContain('where organization_id = $1 and violation_id = $2');
    expect(sql).toContain('status = any($4::text[])');
    expect(params).toEqual(['org-1', 'v1', 'acknowledged', ['new']]);
    // Workflow state only: severity, rule, athlete, evidence, details are
    // never in the SET.
    const setClause = sql.slice(sql.toLowerCase().indexOf('set '), sql.toLowerCase().indexOf('where'));
    for (const forbidden of ['severity', 'rule_id', 'athlete_id', 'evidence', 'details']) {
      expect(setClause).not.toContain(forbidden);
    }
    // Acknowledgement never stamps escalation records.
    expect(
      currentClient.query.mock.calls.filter(([q]) => q.includes('violation_escalations')),
    ).toHaveLength(0);
  });

  test('resolve leaves only from acknowledged or escalated, closes the escalation track, and stamps open escalation rows', async () => {
    currentClient.query.mockResolvedValue({ rows: [{ violation_id: 'v1', status: 'resolved' }] });

    const applied = await transitionComplianceViolation({
      organizationId: 'org-1',
      violationId: 'v1',
      transition: 'resolve',
    });

    expect(applied).toBe(true);
    const [sql, params] = currentClient.query.mock.calls[0];
    expect(params).toEqual(['org-1', 'v1', 'resolved', ['acknowledged', 'escalated']]);
    // status='resolved' with escalation_status still in_progress is the
    // contradictory state this CASE exists to make unrepresentable.
    expect(sql).toMatch(/escalation_status = case\s+when \$3 = 'resolved' and status = 'escalated' then 'resolved'/);

    const [stampSql, stampParams] = currentClient.query.mock.calls[1];
    expect(stampSql).toContain('update pilot.violation_escalations');
    expect(stampSql).toContain('set resolved_at = now()');
    expect(stampSql).toContain('where organization_id = $1 and violation_id = $2 and resolved_at is null');
    expect(stampParams).toEqual(['org-1', 'v1']);
    // History is stamped, never deleted.
    expect(stampSql).not.toContain('delete');
  });

  test('dismiss leaves only from new or acknowledged and never touches escalation records', async () => {
    currentClient.query.mockResolvedValue({ rows: [{ violation_id: 'v1', status: 'dismissed' }] });

    const applied = await transitionComplianceViolation({
      organizationId: 'org-1',
      violationId: 'v1',
      transition: 'dismiss',
    });

    expect(applied).toBe(true);
    const [, params] = currentClient.query.mock.calls[0];
    expect(params).toEqual(['org-1', 'v1', 'dismissed', ['new', 'acknowledged']]);
    expect(
      currentClient.query.mock.calls.filter(([q]) => q.includes('violation_escalations')),
    ).toHaveLength(0);
    expect(currentClient.query).toHaveBeenCalledTimes(1);
  });

  test('a stale state, foreign org, or missing row reports false and writes nothing further', async () => {
    // resolved -> acknowledged, dismissed -> resolved, a second concurrent
    // click, and a cross-org id all arrive as the same zero-row CAS miss.
    currentClient.query.mockResolvedValue({ rows: [] });

    const applied = await transitionComplianceViolation({
      organizationId: 'org-1',
      violationId: 'v-decided',
      transition: 'resolve',
    });

    expect(applied).toBe(false);
    expect(currentClient.query).toHaveBeenCalledTimes(1);
  });
});

describe('createComplianceViolation', () => {
  function params(severity: string) {
    return {
      organizationId: 'org-1',
      ruleId: 'rule-1',
      videoSessionId: null,
      athleteId: 'ath-1',
      detectedByAccountId: 'acct-1',
      severity,
      details: {},
    };
  }

  // The violation insert and the rule lookup that decides whether to
  // auto-file an escalation both run on the transaction client, not the
  // top-level query()/queryOne() -- one transaction, matching
  // trainingHolds.ts:placeTrainingHold's own pairing.
  test.each(['critical', 'high', 'medium', 'low'])('accepts the %s severity', async (severity) => {
    currentClient.query
      .mockResolvedValueOnce({ rows: [{ violation_id: 'v1' }] }) // violation insert
      .mockResolvedValueOnce({ rows: [] }); // rule lookup: no matching rule found

    await expect(createComplianceViolation(params(severity))).resolves.toEqual({ violation_id: 'v1' });
    expect(mockQuery).not.toHaveBeenCalled();
  });

  // The column has no check constraint, so anything stored outside the four
  // buckets is counted by nothing in getOrganizationViolationSummary and shows
  // up as a violation with no severity anywhere it is ranked.
  test('refuses a severity outside the vocabulary before writing anything', async () => {
    await expect(createComplianceViolation(params('URGENT!!'))).rejects.toThrow('Unsupported severity');
    expect(mockQuery).not.toHaveBeenCalled();
    expect(currentClient.query).not.toHaveBeenCalled();
  });

  test('reports the refusal as a 400, not a masked 500', async () => {
    const refusal = await createComplianceViolation(params('URGENT!!')).catch((error) => error);

    expect(jsonError(refusal).status).toBe(400);
  });

  // The finding this closes: pilot.compliance_rules.escalation_level was
  // seeded and read back to the compliance centre's UI, but nothing ever
  // acted on it. A violation against a rule configured for a given level now
  // auto-files a pull-surface escalation targeting the matching role, reusing
  // escalationLadder.ts's fileEscalation exactly like every other producer.
  describe('auto-escalation on rule escalation_level', () => {
    function mockRule(escalationLevel: string, ruleName = 'Physical Injury Prevention') {
      currentClient.query.mockResolvedValueOnce({ rows: [{ rule_name: ruleName, escalation_level: escalationLevel }] });
    }

    test("escalation_level 'coach' auto-files an escalation targeting 'coach'", async () => {
      currentClient.query.mockResolvedValueOnce({ rows: [{ violation_id: 'v1' }] });
      mockRule('coach');

      await createComplianceViolation(params('high'));

      expect(currentClient.query).toHaveBeenCalledTimes(3);
      const [escalationSql, escalationParams] = currentClient.query.mock.calls[2];
      expect(escalationSql).toContain('insert into pilot.safety_escalations');
      expect(escalationParams).toEqual([
        'org-1', expect.any(String), 'compliance_violation', 'v1', 'ath-1',
        'high', expect.stringContaining('Physical Injury Prevention'), 'coach',
        'system', null, null, expect.any(String),
      ]);
    });

    test("escalation_level 'admin' auto-files an escalation targeting 'organization_admin' (the canonical modern role name)", async () => {
      currentClient.query.mockResolvedValueOnce({ rows: [{ violation_id: 'v1' }] });
      mockRule('admin');

      await createComplianceViolation(params('critical'));

      const [, escalationParams] = currentClient.query.mock.calls[2];
      expect(escalationParams).toEqual(expect.arrayContaining(['organization_admin']));
    });

    // Compliance severities ('critical','high','medium','low') and
    // escalationLadder.ts's near-miss-inherited severities
    // ('low','moderate','high','critical') are different, unreconciled
    // vocabularies -- 'medium' is the one value with no same-named
    // counterpart and must map to 'moderate', not pass through raw and fail
    // the escalation table's own CHECK constraint.
    test("severity 'medium' maps to escalation severity 'moderate'", async () => {
      currentClient.query.mockResolvedValueOnce({ rows: [{ violation_id: 'v1' }] });
      mockRule('coach');

      await createComplianceViolation(params('medium'));

      const [, escalationParams] = currentClient.query.mock.calls[2];
      expect(escalationParams[5]).toBe('moderate');
    });

    test.each(['board', 'parent'])(
      "escalation_level '%s' does not auto-file -- no safe SafetyEscalationTargetRole exists for it",
      async (escalationLevel) => {
        currentClient.query.mockResolvedValueOnce({ rows: [{ violation_id: 'v1' }] });
        mockRule(escalationLevel);

        await createComplianceViolation(params('critical'));

        // Only the violation insert and the rule lookup run; no third call.
        expect(currentClient.query).toHaveBeenCalledTimes(2);
      },
    );

    test('a rule_id that does not resolve in this organization skips escalation without failing the violation write', async () => {
      currentClient.query
        .mockResolvedValueOnce({ rows: [{ violation_id: 'v1' }] })
        .mockResolvedValueOnce({ rows: [] }); // rule lookup finds nothing

      await expect(createComplianceViolation(params('critical'))).resolves.toEqual({ violation_id: 'v1' });
      expect(currentClient.query).toHaveBeenCalledTimes(2);
    });

    test('the escalation reason names the violated rule and the sourceId is the new violation_id', async () => {
      currentClient.query.mockResolvedValueOnce({ rows: [{ violation_id: 'v-escalated' }] });
      mockRule('coach', 'Code of Conduct');

      await createComplianceViolation(params('high'));

      const [, escalationParams] = currentClient.query.mock.calls[2];
      expect(escalationParams[3]).toBe('v-escalated'); // source_id
      expect(escalationParams[6]).toContain('Code of Conduct'); // reason
    });
  });
});

describe('getOrganizationViolationSummary', () => {
  function summaryRow(overrides: Record<string, number> = {}) {
    return {
      total: 14,
      total_athletes: 9,
      critical: 1,
      critical_athletes: 1,
      high: 13,
      high_athletes: 8,
      medium: 0,
      medium_athletes: 0,
      low: 0,
      low_athletes: 0,
      status_new: 14,
      status_new_athletes: 9,
      status_acknowledged: 0,
      status_acknowledged_athletes: 0,
      status_escalated: 0,
      status_escalated_athletes: 0,
      status_resolved: 0,
      status_resolved_athletes: 0,
      status_dismissed: 0,
      status_dismissed_athletes: 0,
      ...overrides,
    };
  }

  // 'Critical: 1' plus the date a director was in the building names the
  // athlete it belongs to, however large the register is overall.
  test('withholds a board bucket drawn from fewer than five athletes', async () => {
    mockQueryOne.mockResolvedValueOnce(summaryRow());

    const summary = await getOrganizationViolationSummary('org-1', { audience: 'board' });

    expect(summary.severity.critical).toEqual({ status: 'insufficient_data', count: null });
    expect(summary.severity.high).toEqual({ status: 'available', count: 13 });
    expect(summary.total).toEqual({ status: 'available', count: 14 });
    expect(summary.minimumCohortSize).toBe(5);
  });

  test('reports an empty register as unavailable rather than a measured zero', async () => {
    mockQueryOne.mockResolvedValueOnce(summaryRow({
      total: 0,
      total_athletes: 0,
      critical: 0,
      critical_athletes: 0,
      high: 0,
      high_athletes: 0,
      status_new: 0,
      status_new_athletes: 0,
    }));

    const summary = await getOrganizationViolationSummary('org-1', { audience: 'board' });

    expect(summary.total).toEqual({ status: 'unavailable', count: null });
    expect(summary.severity.critical).toEqual({ status: 'unavailable', count: null });
    expect(summary.status.new).toEqual({ status: 'unavailable', count: null });
  });

  // The gym's own admin runs the program and needs the exact figure to act on.
  test('leaves an organization admin the exact counts', async () => {
    mockQueryOne.mockResolvedValueOnce(summaryRow());

    const summary = await getOrganizationViolationSummary('org-1', { audience: 'organization_admin' });

    expect(summary.severity.critical).toEqual({ status: 'insufficient_data', count: 1 });
    expect(summary.total).toEqual({ status: 'available', count: 14 });
  });

  test('sizes every cohort by aggregate alone and selects no athlete identifier', async () => {
    mockQueryOne.mockResolvedValueOnce(summaryRow());

    await getOrganizationViolationSummary('org-1', { audience: 'board' });

    const [sql, params] = mockQueryOne.mock.calls[0];
    expect(params).toEqual(['org-1']);
    expect(sql).toContain("count(distinct athlete_id) filter (where severity = 'critical')");
    expect(sql).toContain("count(distinct athlete_id) filter (where status = 'escalated')");
    const preceding = (sql as string).split('athlete_id').slice(0, -1);
    expect(preceding.every((chunk) => chunk.endsWith('count(distinct '))).toBe(true);
  });

  test('binds the status filter rather than interpolating it', async () => {
    mockQueryOne.mockResolvedValueOnce(summaryRow());

    await getOrganizationViolationSummary('org-1', { audience: 'board', status: 'escalated' });

    const [sql, params] = mockQueryOne.mock.calls[0];
    expect(sql).toContain('and status = $2');
    expect(params).toEqual(['org-1', 'escalated']);
  });

  test('refuses to invent a summary when the aggregate query returns nothing', async () => {
    mockQueryOne.mockResolvedValueOnce(null);

    await expect(getOrganizationViolationSummary('org-1', { audience: 'board' }))
      .rejects.toThrow('COMPLIANCE_SUMMARY_UNAVAILABLE');
  });
});

describe('getComplianceRulesByCategory', () => {
  // 'medium' > 'critical' alphabetically, so ordering on the raw text column
  // put the least severe rules at the top of the compliance centre.
  test('ranks severity explicitly rather than sorting the text column', async () => {
    await getComplianceRulesByCategory('org-1');

    const [sql] = mockQuery.mock.calls[0];
    expect(sql).not.toContain('order by severity desc');
    expect(sql).toContain("when 'critical' then 1");
    expect(sql).toContain("when 'low' then 4");
  });
});

// Lane N4-01: the count the cleared-tonight answer lists as a fact on file.
describe('countOpenViolationsByAthlete', () => {
  test('counts by athlete, in this organization, using the module’s one definition of open', async () => {
    mockQuery.mockResolvedValueOnce([
      { athlete_id: 'ath-1', open_count: 2 },
      { athlete_id: 'ath-2', open_count: 1 },
    ]);

    const counts = await countOpenViolationsByAthlete('org-1');

    expect(counts.get('ath-1')).toBe(2);
    expect(counts.get('ath-2')).toBe(1);
    // An athlete with none has no entry; the caller reads that as zero.
    expect(counts.has('ath-3')).toBe(false);
    const [sql, params] = mockQuery.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('where organization_id = $1 and status = any($2::text[])');
    expect(sql).toContain('group by athlete_id');
    expect(params).toEqual(['org-1', [...COMPLIANCE_VIOLATION_OPEN_STATUSES]]);
    // Resolved and dismissed are closed records, not open ones.
    expect(params[1]).toEqual(['new', 'acknowledged', 'escalated']);
  });
});

describe('getOrganizationViolations', () => {
  test('athleteIds narrows the list to exactly those athletes, as an array parameter', async () => {
    await getOrganizationViolations('org-1', { athleteIds: ['ath-own', 'ath-covered'] });
    expect(mockQuery).toHaveBeenCalledTimes(1);
    const [sql, params] = mockQuery.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('athlete_id = any($2::text[])');
    expect(sql).not.toContain('coach_id');
    expect(params).toEqual(['org-1', ['ath-own', 'ath-covered'], 50]);
  });

  test('an empty reach list is an empty list, not the whole organization', async () => {
    await getOrganizationViolations('org-1', { athleteIds: [] });
    const [sql, params] = mockQuery.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('athlete_id = any($2::text[])');
    expect(params[1]).toEqual([]);
  });

  test('no athleteIds means the organization view, with no per-athlete narrowing', async () => {
    await getOrganizationViolations('org-1', {});
    const [sql, params] = mockQuery.mock.calls[0] as [string, unknown[]];
    expect(sql).not.toContain('any($');
    expect(params).toEqual(['org-1', 50]);
  });

  // Lane N4-01: the admin screen printed "Athlete: ath-017 / Rule: rule-xxx".
  // The names ride on the row. Each lookup is tied to the violation's own
  // organization as well as the id, so a name never crosses gyms.
  test('the list read names the athlete and the rule, each within the violation’s own organization', async () => {
    mockQuery.mockResolvedValueOnce([
      { violation_id: 'v1', rule_id: 'rule-1', athlete_id: 'ath-1', athlete_name: 'Jordan T.', rule_name: 'Headgear worn' },
    ]);

    const rows = await getOrganizationViolations('org-1', {});

    expect(rows[0].athlete_name).toBe('Jordan T.');
    expect(rows[0].rule_name).toBe('Headgear worn');
    const [sql] = mockQuery.mock.calls[0] as [string, unknown[]];
    const flat = sql.replace(/\s+/g, ' ');
    expect(flat).toContain(
      '(select named_athlete.full_name from pilot.athletes named_athlete'
      + ' where named_athlete.organization_id = pilot.compliance_violations.organization_id'
      + ' and named_athlete.athlete_id = pilot.compliance_violations.athlete_id) as athlete_name',
    );
    expect(flat).toContain(
      '(select named_rule.rule_name from pilot.compliance_rules named_rule'
      + ' where named_rule.organization_id = pilot.compliance_violations.organization_id'
      + ' and named_rule.rule_id = pilot.compliance_violations.rule_id) as rule_name',
    );
  });

  // The names are columns of rows the caller was already given. They must not
  // widen which rows come back: a coach's reach list still narrows the read.
  test('naming the record does not change which rows a narrowed read returns', async () => {
    await getOrganizationViolations('org-1', { athleteIds: ['ath-own'], status: 'dismissed' });
    const [sql, params] = mockQuery.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('athlete_id = any($2::text[])');
    expect(sql).toContain('status = $3');
    expect(params).toEqual(['org-1', ['ath-own'], 'dismissed', 50]);
  });

  // COMPREG-1: rows filed at one instant had no fixed order, so a page edge
  // between them could skip or repeat a row. violation_id is the second key.
  test('the order is created_at, then violation_id, both newest first', async () => {
    await getOrganizationViolations('org-1', {});
    const [sql] = mockQuery.mock.calls[0] as [string, unknown[]];
    expect(sql.replace(/\s+/g, ' ')).toContain('order by created_at desc, violation_id desc limit $2');
  });

  // Every other caller (Safety Review, the deletion suites) passes none of the
  // new options, so it gets no new column and no new parameter.
  test('without register the select list carries no position and no filing source', async () => {
    await getOrganizationViolations('org-1', { limit: 201 });
    const [sql, params] = mockQuery.mock.calls[0] as [string, unknown[]];
    expect(sql).not.toContain('position_at');
    expect(sql).not.toContain('filed_from_film_study');
    expect(sql).not.toContain('details');
    expect(params).toEqual(['org-1', 201]);
  });

  test('a position reads the rows after it, as bound values, after every filter', async () => {
    await getOrganizationViolations('org-1', {
      register: true,
      status: 'new',
      severity: 'critical',
      before: { createdAt: '2026-08-10T00:00:00.000123Z', violationId: 'v9' },
    });
    const [sql, params] = mockQuery.mock.calls[0] as [string, unknown[]];
    const flat = sql.replace(/\s+/g, ' ');
    expect(flat).toContain(`to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as position_at`);
    expect(flat).toContain('and (created_at, violation_id) < ($5::timestamptz, $6)');
    expect(params).toEqual(['org-1', 'film_study_proposal', 'new', 'critical', '2026-08-10T00:00:00.000123Z', 'v9', 50]);
  });
});

// VIDSTATE-1 (14E-F5): the filings already made from Film Study proposals,
// read back so a reload does not offer Escalate again.
describe('listFilmStudyProposalEscalations', () => {
  test('no proposal ids reads nothing', async () => {
    const result = await listFilmStudyProposalEscalations('org-1', []);
    expect(result.size).toBe(0);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test('reads this organization\'s Film Study filings for the given proposals only, rule name matched on the same organization', async () => {
    mockQuery.mockResolvedValueOnce([
      { proposal_id: 'p1', rule_name: 'Guard drops', severity: 'high' },
      { proposal_id: 'p1', rule_name: 'Injury', severity: 'critical' },
      { proposal_id: 'p2', rule_name: null, severity: 'low' },
    ]);

    const result = await listFilmStudyProposalEscalations('org-1', ['p1', 'p2', 'p1']);

    const [sql, params] = mockQuery.mock.calls[0];
    expect(params).toEqual(['org-1', 'film_study_proposal', ['p1', 'p2']]);
    expect(sql).toMatch(/v\.organization_id = \$1/);
    expect(sql).toMatch(/details->>'source' = \$2/);
    expect(sql).toMatch(/details->>'proposal_id' = any\(\$3::text\[\]\)/);
    expect(sql).toMatch(/r\.organization_id = v\.organization_id and r\.rule_id = v\.rule_id/);
    expect(sql).toMatch(/order by v\.created_at asc/);
    expect(result.get('p1')).toEqual([
      { rule_name: 'Guard drops', severity: 'high' },
      { rule_name: 'Injury', severity: 'critical' },
    ]);
    expect(result.get('p2')).toEqual([{ rule_name: null, severity: 'low' }]);
    // Only rule name and severity travel: no athlete, video or violation id.
    expect(Object.keys(result.get('p1')![0]).sort()).toEqual(['rule_name', 'severity']);
  });
});
