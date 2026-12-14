// D16-WIDEN: the switched-off test logins the account cleanup now retires
// (reason TEST_ID_SWITCHED_OFF), and the check that guards a test parent's
// cascade into athletes.
//
// Jason, D16: "Remove all test logins" (OD-2026-10-08-009); 2026-12-03, after
// production report run 47228606322: "A, widen then apply". App Overwatch's GO
// on #2399 picked Q1 A: a test parent retires only when every athlete its
// cascade reaches is in ppbf-default-org, held only by test-parent candidates,
// with no switched-on login and no email; any other case holds.
//
// The staff and parent ids below are the test ids App Overwatch read in that
// private report (the shadow_guardian digits are stand-ins: the brief gives no
// digit count). No real person's id or address is written here: the owner's
// own coach login is a stand-in of the same shape, and keep-list addresses are
// read from the module at run time.
//
// As in accountCleanupPlan.test.ts, the module is real ESM and every case runs
// in one real `node` child process. Exports this lane adds are read off the
// module namespace, so a missing one is undefined rather than a load error.

import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const MODULE_URL = pathToFileURL(
  path.resolve(__dirname, '../../../scripts/lib/account-cleanup-plan.mjs'),
).href;

const ORG = 'ppbf-default-org';

const STAFF_TEST_IDS: Record<string, string[]> = {
  organization_admin: [
    'loginfix_admin_173642',
    'org_admin_shadow',
    'phase4_admin_145459',
    'phase4_admin_151648',
    'postdeploy_admin_165247',
  ],
  platform_owner: [
    'admin_001',
    'browser_admin_20260719174121',
    'phase4_owner_145532',
    'phase4_owner_151716',
    'platform_owner_001',
    'platform_owner_1784121831',
    'po_phase3_20260718224628',
    'po_phase3_20260718224700',
    'po_phase3_20260718225332',
    'po_phase3gate_20260718225301',
    'po_phase3role_20260718225348',
    'postdeploy_owner_165511',
    'stress_admin_1784426239746',
    'stress_admin_1784495016',
  ],
};

const PARENT_TEST_IDS = [
  'guardian_shadow',
  'shadow_guardian_1',
  'shadow_guardian_42',
  ...Array.from({ length: 11 }, (_, index) => `shadow_guardian_${1784000000 + index}`),
  'shadow_guardian_1784426239746',
];

const NEAR_MISS_STAFF: Array<[string, string]> = [
  ['phase4_adminX', 'organization_admin'],
  ['phase4_admin_14545', 'organization_admin'],
  ['phase4_admin_1454590', 'organization_admin'],
  ['PHASE4_ADMIN_145459', 'organization_admin'],
  ['phase4_admin_145459\n', 'organization_admin'],
  ['phase4_admin_145459 ', 'organization_admin'],
  [' phase4_admin_145459', 'organization_admin'],
  ['xorg_admin_shadow', 'organization_admin'],
  ['org_admin_shadow2', 'organization_admin'],
  ['org_admin_shadow_', 'organization_admin'],
  ['loginfix_admin_', 'organization_admin'],
  ['postdeploy_admin_16524a', 'organization_admin'],
  ['admin_0010', 'platform_owner'],
  ['admin_002', 'platform_owner'],
  ['admin_01', 'platform_owner'],
  ['platform_owner_0010', 'platform_owner'],
  ['platform_owner_178412183', 'platform_owner'],
  ['stress_admin_17844262397', 'platform_owner'],
  ['stress_admin_178442623974', 'platform_owner'],
  ['po_phase3_2026071822462', 'platform_owner'],
  ['browser_admin_202607191741211', 'platform_owner'],
  ['po_phase3x_20260718224628', 'platform_owner'],
  ['jason_admin', 'organization_admin'],
  ['john.smith', 'platform_owner'],
];

const NEAR_MISS_PARENTS = [
  'guardian_shadow_2',
  'guardian_shadow2',
  'xguardian_shadow',
  'shadow_guardian_',
  'shadow_guardian_12a',
  'shadow_guardian_1\n',
  'Shadow_guardian_1',
  'xshadow_guardian_1',
  'shadow_guardian_-1',
  // An Arabic-Indic digit: [0-9] is ASCII only.
  'shadow_guardian_١',
];

type Row = Record<string, unknown>;

function row(overrides: Row & { account_id: string }): Row {
  return {
    login_email: null,
    role: 'coach',
    organization_id: ORG,
    organization_status: 'active',
    is_platform_owner: false,
    athlete_id: null,
    athlete_record_live: false,
    active_flag: false,
    deleted_at: null,
    ...overrides,
  };
}

// One reached athlete, as PARENT_CASCADE_READ_SQL returns it.
function link(parent: string, athleteId: string, overrides: Row = {}): Row {
  return {
    parent_account_id: parent,
    athlete_organization_id: ORG,
    athlete_id: athleteId,
    guardian_account_ids: [parent],
    has_accountless_guardian: false,
    athlete_login_switched_on: false,
    athlete_login_has_email: false,
    athlete_login_account_ids: [],
    ...overrides,
  };
}

// Rows that stay as they are in every scenario. Keep-list addresses are filled
// in inside the child process from KEEP_LOGIN_EMAILS (index noted).
const CONTEXT: Row[] = [
  row({ account_id: 'k-owner', keepEmail: 0, role: 'platform_owner', organization_id: 'ppbf-platform', is_platform_owner: true, active_flag: true }),
  row({ account_id: 'k-gym-admin', keepEmail: 1, role: 'organization_admin', active_flag: true }),
  // The shared coach test login (OD-2026-10-19-012).
  row({ account_id: 'k-coach-shared', keepEmail: 3, organization_id: 'punxsy_prominence', active_flag: true }),
  // On the hold list; waits for Jason.
  row({ account_id: 'admin-local-probe', role: 'admin' }),
  // The last active admin of a test gym.
  row({ account_id: 'gym3-admin', login_email: 'gym3-admin@example.org', role: 'organization_admin', organization_id: 'audit-test-gym3', active_flag: true }),
  // The re-homed parent test login.
  row({ account_id: 'rehomed-parent', login_email: 'parent-test@example.org', role: 'parent', organization_id: 'punxsy_prominence', active_flag: true }),
  // A stand-in for the owner's own coach login: coach_<name>, switched off, no email.
  row({ account_id: 'coach_realname', role: 'coach' }),
  // A switched-off real staff member in a live gym.
  row({ account_id: 'staff-off', login_email: 'staff@example.org', organization_id: 'gym-live' }),
  // Residue in a gym that is not live: today's only retire reason.
  row({ account_id: 'r-residue', organization_id: 'gym-closed', organization_status: 'suspended' }),
  // A placeholder athlete's own login, switched off: skipped as today.
  row({ account_id: 'ph-ath-login-1', role: 'athlete', athlete_id: 'PH-ATH-1', athlete_record_live: true }),
];

const STAFF_ROWS = Object.entries(STAFF_TEST_IDS).flatMap(([role, ids]) => ids.map((id) => row({ account_id: id, role })));
const PARENT_ROWS = PARENT_TEST_IDS.map((id) => row({ account_id: id, role: 'parent' }));

const BASE_LINKS = [
  link('guardian_shadow', 'PH-ATH-1'),
  link('guardian_shadow', 'PH-ATH-2', { guardian_account_ids: ['guardian_shadow', 'shadow_guardian_1'] }),
  link('shadow_guardian_1', 'PH-ATH-2', { guardian_account_ids: ['guardian_shadow', 'shadow_guardian_1'] }),
];

interface Scenario {
  rows: Row[];
  links?: Row[];
  checked?: string[];
  noCascade?: boolean;
  alsoRetire?: string[];
  elsewhere?: string[] | null;
}

const P = 'shadow_guardian_9001';
const parentScenario = (links: Row[], extraRows: Row[] = [], options: Partial<Scenario> = {}): Scenario => ({
  rows: [...CONTEXT, row({ account_id: P, role: 'parent' }), ...extraRows],
  links,
  checked: [P, ...extraRows.filter((extra) => extra.role === 'parent').map((extra) => extra.account_id as string)],
  ...options,
});

const SCENARIOS: Record<string, Scenario> = {
  base: { rows: [...CONTEXT, ...STAFF_ROWS, ...PARENT_ROWS], links: BASE_LINKS, checked: PARENT_TEST_IDS },
  withoutTestIds: { rows: [...CONTEXT], links: [], checked: [] },
  withoutParents: { rows: [...CONTEXT, ...STAFF_ROWS], links: [], checked: [] },
  oneMoreAthlete: {
    rows: [...CONTEXT, ...STAFF_ROWS, ...PARENT_ROWS],
    links: [...BASE_LINKS, link('guardian_shadow', 'PH-ATH-3')],
    checked: PARENT_TEST_IDS,
  },
  oneFewerAthlete: {
    rows: [...CONTEXT, ...STAFF_ROWS, ...PARENT_ROWS],
    links: BASE_LINKS.slice(1),
    checked: PARENT_TEST_IDS,
  },
  baseNoCascadeOption: { rows: [...CONTEXT, ...STAFF_ROWS, ...PARENT_ROWS], noCascade: true },

  // A listed staff id that is not a switched-off test login in the test gym.
  staffWithEmail: { rows: [...CONTEXT, row({ account_id: 'phase4_admin_145459', role: 'organization_admin', login_email: 'x@example.org' })] },
  staffActive: { rows: [...CONTEXT, row({ account_id: 'phase4_admin_145459', role: 'organization_admin', active_flag: true })] },
  staffOtherLiveOrg: { rows: [...CONTEXT, row({ account_id: 'phase4_admin_145459', role: 'organization_admin', organization_id: 'punxsy_prominence' })] },
  staffNotLiveOrg: { rows: [...CONTEXT, row({ account_id: 'phase4_admin_145459', role: 'organization_admin', organization_id: 'gym-closed', organization_status: 'suspended' })] },
  staffOtherRole: { rows: [...CONTEXT, row({ account_id: 'phase4_admin_145459', role: 'coach' })] },
  staffOtherAdminRole: { rows: [...CONTEXT, row({ account_id: 'phase4_admin_145459', role: 'platform_owner' })] },
  staffPlatformOwnerFlag: { rows: [...CONTEXT, row({ account_id: 'admin_001', role: 'platform_owner', is_platform_owner: true })] },
  staffAthleteLink: { rows: [...CONTEXT, row({ account_id: 'phase4_admin_145459', role: 'organization_admin', athlete_id: 'X-1' })] },
  staffSoftDeleted: { rows: [...CONTEXT, row({ account_id: 'phase4_admin_145459', role: 'organization_admin', deleted_at: '2026-11-01T00:00:00Z' })] },
  staffNamed: { rows: [...CONTEXT, row({ account_id: 'phase4_admin_145459', role: 'organization_admin' })], alsoRetire: ['phase4_admin_145459'] },

  // A listed parent id that is not a switched-off test login in the test gym.
  parentWithEmail: { rows: [...CONTEXT, row({ account_id: 'guardian_shadow', role: 'parent', login_email: 'g@example.org' })], links: [], checked: ['guardian_shadow'] },
  parentActive: { rows: [...CONTEXT, row({ account_id: 'guardian_shadow', role: 'parent', active_flag: true })], links: [], checked: ['guardian_shadow'] },
  parentOtherOrg: { rows: [...CONTEXT, row({ account_id: 'guardian_shadow', role: 'parent', organization_id: 'punxsy_prominence' })], links: [], checked: ['guardian_shadow'] },

  // The cascade check (Q1 A).
  parentClosedPair: parentScenario(
    [link(P, 'PH-ATH-9', { guardian_account_ids: [P, 'shadow_guardian_9002'] }), link('shadow_guardian_9002', 'PH-ATH-9', { guardian_account_ids: [P, 'shadow_guardian_9002'] })],
    [row({ account_id: 'shadow_guardian_9002', role: 'parent' })],
  ),
  parentRealGuardian: parentScenario(
    [link(P, 'PH-ATH-9', { guardian_account_ids: [P, 'real-parent'] })],
    [row({ account_id: 'real-parent', role: 'parent', login_email: 'family@example.org', active_flag: true })],
  ),
  parentAccountlessGuardian: parentScenario([link(P, 'PH-ATH-9', { has_accountless_guardian: true })]),
  parentAccountlessUnknown: parentScenario([link(P, 'PH-ATH-9', { has_accountless_guardian: null })]),
  parentLoginOn: parentScenario([link(P, 'PH-ATH-9', { athlete_login_switched_on: true })]),
  parentLoginOnUnknown: parentScenario([link(P, 'PH-ATH-9', { athlete_login_switched_on: null })]),
  parentLoginEmail: parentScenario([link(P, 'PH-ATH-9', { athlete_login_has_email: true })]),
  parentAthleteOtherOrg: parentScenario([link(P, 'PH-ATH-9', { athlete_organization_id: 'punxsy_prominence' })]),
  parentGuardianSoftDeletedTestId: parentScenario(
    [link(P, 'PH-ATH-9', { guardian_account_ids: [P, 'shadow_guardian_9002'] })],
    [row({ account_id: 'shadow_guardian_9002', role: 'parent', deleted_at: '2026-11-01T00:00:00Z' })],
  ),
  parentGuardianTestIdWithEmail: parentScenario(
    [link(P, 'PH-ATH-9', { guardian_account_ids: [P, 'shadow_guardian_9002'] })],
    [row({ account_id: 'shadow_guardian_9002', role: 'parent', login_email: 'g2@example.org' })],
  ),
  parentGuardianNotRead: parentScenario([link(P, 'PH-ATH-9', { guardian_account_ids: [P, 'shadow_guardian_9003'] })]),
  parentGuardianListMissingSelf: parentScenario([link(P, 'PH-ATH-9', { guardian_account_ids: [] })]),
  parentOneGoodOneBad: parentScenario([link(P, 'PH-ATH-8'), link(P, 'PH-ATH-9', { athlete_login_has_email: true })]),
  // P2 shares a child with P1; P1 is held for another child, so the shared
  // child keeps a guardian that is not retired, and P2 is held too.
  parentCoGuardianHeld: parentScenario(
    [
      link(P, 'PH-ATH-7', { athlete_login_switched_on: true }),
      link(P, 'PH-ATH-9', { guardian_account_ids: [P, 'shadow_guardian_9002'] }),
      link('shadow_guardian_9002', 'PH-ATH-9', { guardian_account_ids: [P, 'shadow_guardian_9002'] }),
    ],
    [row({ account_id: 'shadow_guardian_9002', role: 'parent' })],
  ),
  parentNotChecked: parentScenario([], [], { checked: [] }),
  parentNoCascadeOption: parentScenario([], [], { noCascade: true }),
  parentNamedBad: parentScenario([link(P, 'PH-ATH-9', { athlete_login_has_email: true })], [], { alsoRetire: [P] }),
  parentReachesNone: parentScenario([]),

  // Reviewer findings on #2399: what the trigger closes, gate logins, other gyms.
  parentWithLogin: parentScenario([link(P, 'PH-ATH-9', { athlete_login_account_ids: ['ph-ath-9-login'] })]),
  parentWithoutLogin: parentScenario([link(P, 'PH-ATH-9')]),
  parentReachesGateLogin: parentScenario([link(P, 'PH-ATH-9', { athlete_login_account_ids: ['gate_probe_athlete'] })]),
  parentReachesGateLoginCase: parentScenario([link(P, 'PH-ATH-9', { athlete_login_account_ids: ['GATE_probe_athlete'] })]),
  parentLoginIdsUnknown: parentScenario([link(P, 'PH-ATH-9', { athlete_login_account_ids: null })]),
  parentElsewhere: parentScenario([link(P, 'PH-ATH-9')], [], { elsewhere: [P] }),
  parentElsewhereReachesNone: parentScenario([], [], { elsewhere: [P] }),
  parentElsewhereNotRead: parentScenario([link(P, 'PH-ATH-9')], [], { elsewhere: null }),
  // One athlete id built to read as two cascade lines, against those two.
  fpForgedOne: parentScenario([link(P, `x\ncascade\t${P}\ty`)]),
  fpForgedTwo: parentScenario([link(P, 'x'), link(P, 'y')]),
};

for (const [id, role] of NEAR_MISS_STAFF) {
  SCENARIOS[`near:${JSON.stringify(id)}`] = { rows: [...CONTEXT, row({ account_id: id, role })], links: [], checked: [] };
}
for (const id of NEAR_MISS_PARENTS) {
  SCENARIOS[`nearParent:${JSON.stringify(id)}`] = { rows: [...CONTEXT, row({ account_id: id, role: 'parent' })], links: [], checked: [id] };
}

interface Decision {
  account_id: string;
  disposition: string;
  reason: string;
  cascade_athlete_ids?: string[];
  cascade_athlete_login_ids?: string[];
  cascade_failed_checks?: string[];
}

interface Result {
  byId: Record<string, Decision>;
  retireIds: string[];
  blocked: Array<{ account_id: string; reason: string }>;
  cascadeAthleteIds: string[] | undefined;
  cascadeAthleteLoginIds: string[] | undefined;
  fp: string;
  fpReordered: string;
  legacyFp: string;
  counts: Record<string, number>;
}

let out: {
  results: Record<string, Result>;
  patterns: Record<string, string[]> | null;
  candidates: string[] | null;
  listsMatchingAPattern: number | null;
};

beforeAll(() => {
  const script = `
    import { createHash } from 'node:crypto';
    import { readFileSync } from 'node:fs';
    import * as m from ${JSON.stringify(MODULE_URL)};
    // On stdin: the scenarios are too large for one command-line argument.
    const scenarios = JSON.parse(readFileSync(0, 'utf8'));
    const fill = (rows) => rows.map(({ keepEmail, ...rest }) => (
      keepEmail === undefined ? rest : { ...rest, login_email: m.KEEP_LOGIN_EMAILS[keepEmail] }
    ));
    // The fingerprint as it was before this lane, for the regression check.
    const legacy = (retire) => 'sha256:' + createHash('sha256').update(retire.map((d) => [
      d.account_id, d.athlete_id ?? '', typeof d.login_email === 'string' ? d.login_email.trim().toLowerCase() : '',
      d.role ?? '', d.organization_id ?? '',
    ].join('\\t')).sort().join('\\n')).digest('hex');
    const results = {};
    for (const [name, s] of Object.entries(scenarios)) {
      const options = { alsoRetire: s.alsoRetire ?? [] };
      if (!s.noCascade) {
        options.parentCascade = { checkedAccountIds: s.checked ?? [], rows: s.links ?? [] };
        if (s.elsewhere !== null) options.parentCascade.elsewhereAccountIds = s.elsewhere ?? [];
      }
      const plan = m.planAccountCleanup(fill(s.rows), options);
      results[name] = {
        byId: Object.fromEntries(plan.decisions.map((d) => [d.account_id, {
          account_id: d.account_id, disposition: d.disposition, reason: d.reason,
          cascade_athlete_ids: d.cascade_athlete_ids, cascade_athlete_login_ids: d.cascade_athlete_login_ids,
          cascade_failed_checks: d.cascade_failed_checks,
        }])),
        retireIds: plan.retire.map((d) => d.account_id).sort(),
        blocked: plan.blockedNames,
        cascadeAthleteIds: plan.cascadeAthleteIds,
        cascadeAthleteLoginIds: plan.cascadeAthleteLoginIds,
        fp: m.planFingerprint(plan.retire),
        fpReordered: m.planFingerprint([...plan.retire].reverse()),
        legacyFp: legacy(plan.retire),
        counts: m.reasonCountsByDisposition(plan.decisions),
      };
    }
    const patterns = m.TEST_ID_PATTERNS
      ? Object.fromEntries(Object.entries(m.TEST_ID_PATTERNS).map(([role, list]) => [role, list.map((p) => p.source + '/' + p.flags)]))
      : null;
    const candidates = typeof m.testParentCandidateIds === 'function'
      ? m.testParentCandidateIds(fill(scenarios.base.rows)) : null;
    // A count only: the lists hold addresses, and this goes to a test log.
    const listsMatchingAPattern = m.TEST_ID_PATTERNS
      ? [...m.KEEP_LOGIN_EMAILS, ...m.HOLD_IDENTITIES]
        .filter((entry) => Object.values(m.TEST_ID_PATTERNS).flat().some((p) => p.test(entry))).length
      : null;
    process.stdout.write(JSON.stringify({ results, patterns, candidates, listsMatchingAPattern }));
  `;
  out = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8',
    input: JSON.stringify(SCENARIOS),
    maxBuffer: 64 * 1024 * 1024,
  }));
});

const decision = (scenario: string, id: string): Decision => out.results[scenario].byId[id];

describe('THE POINT: each listed test id retires as TEST_ID_SWITCHED_OFF', () => {
  test.each(Object.values(STAFF_TEST_IDS).flat())('staff test id %s', (id) => {
    expect(decision('base', id)).toMatchObject({ disposition: 'retire', reason: 'TEST_ID_SWITCHED_OFF' });
  });

  test.each(PARENT_TEST_IDS)('test parent %s', (id) => {
    expect(decision('base', id)).toMatchObject({ disposition: 'retire', reason: 'TEST_ID_SWITCHED_OFF' });
  });

  test('the retire set is exactly the 34 listed ids plus today\'s residue', () => {
    expect(out.results.base.retireIds).toEqual(
      [...Object.values(STAFF_TEST_IDS).flat(), ...PARENT_TEST_IDS, 'r-residue'].sort(),
    );
    expect(out.results.base.counts['retire:TEST_ID_SWITCHED_OFF']).toBe(34);
    expect(out.results.base.counts['retire:INACTIVE_RESIDUE']).toBe(1);
  });

  test('a test parent carries the athletes its cascade can reach; the plan lists them once', () => {
    expect(decision('base', 'guardian_shadow').cascade_athlete_ids).toEqual(['PH-ATH-1', 'PH-ATH-2']);
    expect(decision('base', 'shadow_guardian_1').cascade_athlete_ids).toEqual(['PH-ATH-2']);
    expect(decision('base', 'shadow_guardian_42').cascade_athlete_ids).toEqual([]);
    expect(out.results.base.cascadeAthleteIds).toEqual(['PH-ATH-1', 'PH-ATH-2']);
  });
});

describe('what stays as it is', () => {
  test.each([
    ['k-owner', 'keep', 'PLATFORM_OWNER'],
    ['k-gym-admin', 'keep', 'KEEP_LIST'],
    ['k-coach-shared', 'keep', 'KEEP_LIST'],
    ['admin-local-probe', 'hold', 'HOLD_LIST_NEEDS_CONFIRMATION'],
    ['gym3-admin', 'hold', 'LAST_ACTIVE_ADMIN_OF_ORGANIZATION'],
    ['rehomed-parent', 'hold', 'PARENT_ROLE_CASCADES_TO_ATHLETES'],
    ['coach_realname', 'hold', 'INACTIVE_IN_LIVE_GYM'],
    ['staff-off', 'hold', 'INACTIVE_IN_LIVE_GYM'],
    ['r-residue', 'retire', 'INACTIVE_RESIDUE'],
    ['ph-ath-login-1', 'skip', 'LIVE_ATHLETE_RECORD'],
  ])('%s: %s %s', (id, disposition, reason) => {
    expect(decision('base', id)).toMatchObject({ disposition, reason });
    expect(decision('withoutTestIds', id)).toMatchObject({ disposition, reason });
  });
});

describe('a listed id that is not a switched-off test login in the test gym stays as today', () => {
  test.each([
    ['staffWithEmail', 'phase4_admin_145459', 'hold', 'INACTIVE_IN_LIVE_GYM'],
    ['staffActive', 'phase4_admin_145459', 'hold', 'ACTIVE_NOT_ON_KEEP_LIST'],
    ['staffOtherLiveOrg', 'phase4_admin_145459', 'hold', 'INACTIVE_IN_LIVE_GYM'],
    ['staffNotLiveOrg', 'phase4_admin_145459', 'retire', 'INACTIVE_RESIDUE'],
    ['staffOtherRole', 'phase4_admin_145459', 'hold', 'INACTIVE_IN_LIVE_GYM'],
    ['staffOtherAdminRole', 'phase4_admin_145459', 'hold', 'INACTIVE_IN_LIVE_GYM'],
    ['staffPlatformOwnerFlag', 'admin_001', 'keep', 'PLATFORM_OWNER'],
    ['staffAthleteLink', 'phase4_admin_145459', 'hold', 'INACTIVE_IN_LIVE_GYM'],
    ['staffSoftDeleted', 'phase4_admin_145459', 'skip', 'ALREADY_SOFT_DELETED'],
    ['staffNamed', 'phase4_admin_145459', 'retire', 'NAMED_FOR_RETIREMENT'],
    ['parentWithEmail', 'guardian_shadow', 'hold', 'PARENT_ROLE_CASCADES_TO_ATHLETES'],
    ['parentActive', 'guardian_shadow', 'hold', 'PARENT_ROLE_CASCADES_TO_ATHLETES'],
    ['parentOtherOrg', 'guardian_shadow', 'hold', 'PARENT_ROLE_CASCADES_TO_ATHLETES'],
  ])('%s: %s is %s %s', (scenario, id, disposition, reason) => {
    expect(decision(scenario, id)).toMatchObject({ disposition, reason });
  });
});

describe('near misses stay held', () => {
  test.each(NEAR_MISS_STAFF)('staff %j (%s)', (id) => {
    expect(decision(`near:${JSON.stringify(id)}`, id)).toMatchObject({ disposition: 'hold', reason: 'INACTIVE_IN_LIVE_GYM' });
  });

  test.each(NEAR_MISS_PARENTS)('parent %j', (id) => {
    expect(decision(`nearParent:${JSON.stringify(id)}`, id)).toMatchObject({
      disposition: 'hold',
      reason: 'PARENT_ROLE_CASCADES_TO_ATHLETES',
    });
  });
});

describe('a test parent retires only when every athlete its cascade reaches is a test record', () => {
  test('two test parents sharing a test child both retire', () => {
    expect(decision('parentClosedPair', P)).toMatchObject({ disposition: 'retire', reason: 'TEST_ID_SWITCHED_OFF' });
    expect(decision('parentClosedPair', 'shadow_guardian_9002')).toMatchObject({ disposition: 'retire', reason: 'TEST_ID_SWITCHED_OFF' });
    expect(out.results.parentClosedPair.cascadeAthleteIds).toEqual(['PH-ATH-9']);
  });

  test('a test parent whose cascade reaches no athlete retires', () => {
    expect(decision('parentReachesNone', P)).toMatchObject({ disposition: 'retire', reason: 'TEST_ID_SWITCHED_OFF', cascade_athlete_ids: [] });
  });

  test.each([
    ['parentRealGuardian', 'HELD_BY_A_NON_TEST_GUARDIAN'],
    ['parentAccountlessGuardian', 'HELD_BY_A_NON_TEST_GUARDIAN'],
    ['parentAccountlessUnknown', 'HELD_BY_A_NON_TEST_GUARDIAN'],
    ['parentGuardianSoftDeletedTestId', 'HELD_BY_A_NON_TEST_GUARDIAN'],
    ['parentGuardianTestIdWithEmail', 'HELD_BY_A_NON_TEST_GUARDIAN'],
    ['parentGuardianNotRead', 'HELD_BY_A_NON_TEST_GUARDIAN'],
    ['parentGuardianListMissingSelf', 'HELD_BY_A_NON_TEST_GUARDIAN'],
    ['parentLoginOn', 'ATHLETE_LOGIN_IN_USE'],
    ['parentLoginOnUnknown', 'ATHLETE_LOGIN_IN_USE'],
    ['parentLoginEmail', 'ATHLETE_LOGIN_IN_USE'],
    ['parentAthleteOtherOrg', 'ATHLETE_NOT_IN_TEST_ORGANIZATION'],
    ['parentOneGoodOneBad', 'ATHLETE_LOGIN_IN_USE'],
    ['parentReachesGateLogin', 'ATHLETE_LOGIN_IS_GATE_FIXTURE'],
    ['parentReachesGateLoginCase', 'ATHLETE_LOGIN_IS_GATE_FIXTURE'],
    ['parentLoginIdsUnknown', 'ATHLETE_LOGIN_IS_GATE_FIXTURE'],
    ['parentElsewhere', 'GUARDIAN_RECORD_IN_ANOTHER_ORGANIZATION'],
    ['parentElsewhereReachesNone', 'GUARDIAN_RECORD_IN_ANOTHER_ORGANIZATION'],
    ['parentElsewhereNotRead', 'GUARDIAN_RECORDS_ELSEWHERE_NOT_READ'],
  ])('%s: held, never cascaded (%s)', (scenario, check) => {
    const held = decision(scenario, P);
    expect(held).toMatchObject({ disposition: 'hold', reason: 'TEST_PARENT_REACHES_NON_TEST_ATHLETE' });
    expect(held.cascade_failed_checks).toContain(check);
    expect(out.results[scenario].retireIds).not.toContain(P);
    expect(out.results[scenario].cascadeAthleteIds).toEqual([]);
  });

  test('a test parent sharing a child with a held test parent is held too', () => {
    expect(decision('parentCoGuardianHeld', P)).toMatchObject({ disposition: 'hold', reason: 'TEST_PARENT_REACHES_NON_TEST_ATHLETE' });
    const coGuardian = decision('parentCoGuardianHeld', 'shadow_guardian_9002');
    expect(coGuardian).toMatchObject({ disposition: 'hold', reason: 'TEST_PARENT_REACHES_NON_TEST_ATHLETE' });
    expect(coGuardian.cascade_failed_checks).toEqual(['HELD_BY_A_NON_TEST_GUARDIAN']);
    expect(out.results.parentCoGuardianHeld.cascadeAthleteIds).toEqual([]);
  });

  test('the logins the trigger closes with a reached athlete are listed, so the owner sees them', () => {
    expect(decision('parentWithLogin', P)).toMatchObject({
      disposition: 'retire', cascade_athlete_ids: ['PH-ATH-9'], cascade_athlete_login_ids: ['ph-ath-9-login'],
    });
    expect(out.results.parentWithLogin.cascadeAthleteLoginIds).toEqual(['ph-ath-9-login']);
    expect(out.results.parentWithoutLogin.cascadeAthleteLoginIds).toEqual([]);
    expect(out.results.parentReachesGateLogin.cascadeAthleteLoginIds).toEqual([]);
  });

  test('a candidate the cascade read did not cover is held as unknown', () => {
    expect(decision('parentNotChecked', P)).toMatchObject({ disposition: 'hold', reason: 'TEST_PARENT_CASCADE_UNKNOWN' });
    expect(decision('parentNoCascadeOption', P)).toMatchObject({ disposition: 'hold', reason: 'TEST_PARENT_CASCADE_UNKNOWN' });
  });

  test('with no cascade answer at all, the staff test ids still retire and every test parent is held', () => {
    for (const id of Object.values(STAFF_TEST_IDS).flat()) {
      expect(decision('baseNoCascadeOption', id)).toMatchObject({ disposition: 'retire', reason: 'TEST_ID_SWITCHED_OFF' });
    }
    for (const id of PARENT_TEST_IDS) {
      expect(decision('baseNoCascadeOption', id)).toMatchObject({ disposition: 'hold', reason: 'TEST_PARENT_CASCADE_UNKNOWN' });
    }
  });

  test('naming a test parent whose cascade reaches a non-test athlete lifts nothing and is reported', () => {
    expect(decision('parentNamedBad', P)).toMatchObject({ disposition: 'hold', reason: 'TEST_PARENT_REACHES_NON_TEST_ATHLETE' });
    expect(out.results.parentNamedBad.blocked).toEqual([{ account_id: P, reason: 'TEST_PARENT_REACHES_NON_TEST_ATHLETE' }]);
  });

  test('the cascade read is run for exactly the test-parent candidates', () => {
    expect(out.candidates?.sort()).toEqual([...PARENT_TEST_IDS].sort());
  });
});

describe('the patterns', () => {
  const sources = (): Array<[string, string]> => Object.entries(out.patterns ?? {}).flatMap(
    ([role, list]) => list.map((source): [string, string] => [role, source]),
  );

  test('cover the staff and parent roles only', () => {
    expect(Object.keys(out.patterns ?? {}).sort()).toEqual(['organization_admin', 'parent', 'platform_owner']);
  });

  test('each is anchored, has no flags, and varies only in ASCII digits: no catch-all', () => {
    expect(sources().length).toBeGreaterThan(0);
    for (const [, source] of sources()) {
      expect(source).toMatch(
        /^\^[a-z0-9_]+(\[0-9\]\{\d+\}|\[0-9\]\+|\(\[0-9\]\{\d+\}\|\[0-9\]\{\d+\}\))?\$\/$/,
      );
    }
  });

  test('every pattern matches at least one listed id of its role', () => {
    const listed: Record<string, string[]> = { ...STAFF_TEST_IDS, parent: PARENT_TEST_IDS };
    expect(sources().length).toBeGreaterThan(0);
    for (const [role, source] of sources()) {
      const pattern = new RegExp(source.slice(0, source.lastIndexOf('/')));
      expect(listed[role].some((id) => pattern.test(id))).toBe(true);
    }
  });
});

describe('the hold and keep lists', () => {
  // Why rule 9a's place after rule 8 cannot change an outcome today: no entry
  // on either list is a test id, and an address fails the no-email condition.
  test('no entry on either list matches a test-id pattern', () => {
    expect(out.listsMatchingAPattern).toBe(0);
  });
});

describe('fingerprint', () => {
  test('changes when the test ids join the retire set', () => {
    expect(out.results.base.fp).not.toBe(out.results.withoutTestIds.fp);
    expect(out.results.withoutParents.fp).not.toBe(out.results.withoutTestIds.fp);
    expect(out.results.base.fp).not.toBe(out.results.withoutParents.fp);
  });

  test('changes when an athlete the cascade can reach is added or removed', () => {
    expect(out.results.oneMoreAthlete.retireIds).toEqual(out.results.base.retireIds);
    expect(out.results.oneMoreAthlete.fp).not.toBe(out.results.base.fp);
    expect(out.results.oneFewerAthlete.retireIds).toEqual(out.results.base.retireIds);
    expect(out.results.oneFewerAthlete.fp).not.toBe(out.results.base.fp);
  });

  test('changes when a login the trigger closes is added', () => {
    expect(out.results.parentWithLogin.retireIds).toEqual(out.results.parentWithoutLogin.retireIds);
    expect(out.results.parentWithLogin.fp).not.toBe(out.results.parentWithoutLogin.fp);
  });

  test('no athlete id can forge another cascade line', () => {
    expect(out.results.fpForgedOne.cascadeAthleteIds).not.toEqual(out.results.fpForgedTwo.cascadeAthleteIds);
    expect(out.results.fpForgedOne.fp).not.toBe(out.results.fpForgedTwo.fp);
  });

  test('stays order-independent', () => {
    expect(out.results.base.fpReordered).toBe(out.results.base.fp);
  });

  test('a plan that retires no parent hashes exactly as before this lane', () => {
    expect(out.results.withoutParents.fp).toBe(out.results.withoutParents.legacyFp);
    expect(out.results.withoutTestIds.fp).toBe(out.results.withoutTestIds.legacyFp);
    expect(out.results.base.fp).not.toBe(out.results.base.legacyFp);
  });
});

describe('the public counts', () => {
  test('carry reasons and numbers only: no email and no account id', () => {
    const text = JSON.stringify(out.results.base.counts);
    expect(text).not.toMatch(/@/);
    for (const id of [...Object.values(STAFF_TEST_IDS).flat(), ...PARENT_TEST_IDS, 'coach_realname', 'PH-ATH-1']) {
      expect(text).not.toContain(id);
    }
  });
});
