// CL-D16: the keep list and the apply gate of the test login cleanup
// (.github/workflows/cleanup-test-logins.yml). The module is ESM, so, as in
// accountCleanupPlan.test.ts, the cases run in one real `node` child process.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const MODULE_URL = pathToFileURL(
  path.resolve(__dirname, '../../../scripts/lib/account-cleanup-plan.mjs'),
).href;

const WORKFLOW = fs.readFileSync(
  path.resolve(__dirname, '../../../../../.github/workflows/cleanup-test-logins.yml'),
  'utf8',
);

const ROWS = [
  { account_id: 'a-admin', login_email: 'Admin@punxsyprominence.org', role: 'platform_owner', organization_id: 'o0', is_platform_owner: true, active_flag: true, deleted_at: null, athlete_record_live: false },
  { account_id: 'a-ppbf', login_email: 'ppbf@punxsyprominence.org', role: 'organization_admin', organization_id: 'o1', is_platform_owner: false, active_flag: true, deleted_at: null, athlete_record_live: false },
  { account_id: 'a-real', login_email: 'neeko@punxsyprominence.org', role: 'organization_admin', organization_id: 'o1', is_platform_owner: false, active_flag: true, deleted_at: null, athlete_record_live: false },
  { account_id: 'a-live', login_email: null, role: 'athlete', organization_id: 'o1', athlete_id: 'ath1', is_platform_owner: false, active_flag: false, deleted_at: null, athlete_record_live: true },
  { account_id: 'gate_x', login_email: null, role: 'coach', organization_id: 'g', is_platform_owner: false, active_flag: false, deleted_at: null, athlete_record_live: false },
  { account_id: 'r-1', login_email: 'probe@example.org', role: 'coach', organization_id: 'o1', is_platform_owner: false, active_flag: false, deleted_at: null, athlete_record_live: false },
  { account_id: 'r-2', login_email: null, role: 'coach', organization_id: 'o1', is_platform_owner: false, active_flag: false, deleted_at: null, athlete_record_live: false },
  // Gym status: a live gym's switched-off staff are held; gate-run and not-live gyms' are residue.
  { account_id: 'live-off-coach', login_email: 'staff@example.org', role: 'coach', organization_id: 'gym-live', organization_status: 'active', is_platform_owner: false, active_flag: false, deleted_at: null, athlete_record_live: false },
  { account_id: 'live-off-volunteer', login_email: null, role: 'volunteer', organization_id: 'gym-live', organization_status: 'active', is_platform_owner: false, active_flag: false, deleted_at: null, athlete_record_live: false },
  { account_id: 'gate-org-off', login_email: null, role: 'coach', organization_id: 'gate_org_default', organization_status: 'active', is_platform_owner: false, active_flag: false, deleted_at: null, athlete_record_live: false },
  { account_id: 'dead-gym-off', login_email: null, role: 'coach', organization_id: 'gym-closed', organization_status: 'suspended', is_platform_owner: false, active_flag: false, deleted_at: null, athlete_record_live: false },
];

let out: {
  retireIds: string[];
  fp: string;
  fpReordered: string;
  fpFewer: string;
  fpEmailChanged: string;
  fpRoleChanged: string;
  fpOrgChanged: string;
  holdReasons: Record<string, string>;
  inactiveOnlySql: string;
  plainSql: string;
  gates: Record<string, string | null>;
  counts: Record<string, number>;
};

beforeAll(() => {
  const script = `
    import {
      planAccountCleanup, planFingerprint, checkApplyGate, RETIRE_ACCOUNTS_SQL, RETIRE_ACCOUNTS_INACTIVE_ONLY_SQL, reasonCountsByDisposition, APPLY_CONFIRM_PHRASE,
    } from ${JSON.stringify(MODULE_URL)};
    const rows = ${JSON.stringify(ROWS)};
    const plan = planAccountCleanup(rows);
    const fp = planFingerprint(plan.retire);
    const fpReordered = planFingerprint([...plan.retire].reverse());
    const fpFewer = planFingerprint(plan.retire.slice(1));
    const withChange = (change) => planFingerprint(plan.retire.map((d, i) => (i === 0 ? { ...d, ...change } : d)));
    const fpEmailChanged = withChange({ login_email: 'someone.else@example.org' });
    const fpRoleChanged = withChange({ role: 'admin' });
    const fpOrgChanged = withChange({ organization_id: 'another-org' });
    const holdReasons = Object.fromEntries(plan.hold.map((d) => [d.account_id, d.reason]));
    const ok = { confirm: APPLY_CONFIRM_PHRASE, expectedFingerprint: fp, fingerprint: fp };
    const gates = {
      ok: checkApplyGate(ok),
      no_phrase: checkApplyGate({ ...ok, confirm: 'retire test logins' }),
      empty_phrase: checkApplyGate({ ...ok, confirm: undefined }),
      no_expected: checkApplyGate({ ...ok, expectedFingerprint: undefined }),
      malformed_expected: checkApplyGate({ ...ok, expectedFingerprint: 'sha256:abc' }),
      mismatch: checkApplyGate({ ...ok, fingerprint: fpFewer }),
    };
    process.stdout.write(JSON.stringify({
      retireIds: plan.retire.map((d) => d.account_id), fp, fpReordered, fpFewer, gates,
      fpEmailChanged, fpRoleChanged, fpOrgChanged, holdReasons,
      inactiveOnlySql: RETIRE_ACCOUNTS_INACTIVE_ONLY_SQL, plainSql: RETIRE_ACCOUNTS_SQL,
      counts: reasonCountsByDisposition(plan.decisions),
    }));
  `;
  out = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' }));
});

describe('keep list', () => {
  test('ppbf@, Admin@, a named real login, a live athlete login and a gate fixture are never in the retire set', () => {
    expect(out.retireIds.sort()).toEqual(['dead-gym-off', 'gate-org-off', 'r-1', 'r-2']);
  });

  test('counts per disposition and reason carry no email and no account id', () => {
    const text = JSON.stringify(out.counts);
    expect(text).not.toMatch(/@|a-admin|a-ppbf|r-1|gate_x/);
    expect(out.counts['retire:INACTIVE_RESIDUE']).toBe(4);
    expect(out.counts['hold:INACTIVE_IN_LIVE_GYM']).toBe(2);
    expect(out.counts['keep:KEEP_LIST']).toBe(1);
    expect(out.counts['keep:PLATFORM_OWNER']).toBe(1);
  });
});

describe('live gyms', () => {
  test('a switched-off login in a live gym is held, never retired as residue', () => {
    expect(out.holdReasons['live-off-coach']).toBe('INACTIVE_IN_LIVE_GYM');
    expect(out.holdReasons['live-off-volunteer']).toBe('INACTIVE_IN_LIVE_GYM');
    expect(out.retireIds).not.toContain('live-off-coach');
    expect(out.retireIds).not.toContain('live-off-volunteer');
  });

  test('a gate-run organization, even marked active, and a gym that is not active are residue', () => {
    expect(out.retireIds).toEqual(expect.arrayContaining(['gate-org-off', 'dead-gym-off']));
  });
});

describe('retire statement of the workflow path', () => {
  test('refuses an active row; the plain statement is unchanged', () => {
    expect(out.inactiveOnlySql).toMatch(/and active_flag = false\s+returning account_id/);
    expect(out.plainSql).not.toMatch(/and active_flag = false/);
    expect(out.inactiveOnlySql.replace(/\s+and active_flag = false/, '')).toBe(out.plainSql);
  });
});

describe('fingerprint and apply gate', () => {
  test('fingerprint is sha256, order-independent, and changes when the set changes', () => {
    expect(out.fp).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(out.fpReordered).toBe(out.fp);
    expect(out.fpFewer).not.toBe(out.fp);
  });

  test('fingerprint changes with a retired login email, role or organization', () => {
    expect(out.fpEmailChanged).not.toBe(out.fp);
    expect(out.fpRoleChanged).not.toBe(out.fp);
    expect(out.fpOrgChanged).not.toBe(out.fp);
  });

  test('apply goes on only with the exact phrase and the matching fingerprint', () => {
    expect(out.gates.ok).toBeNull();
  });

  test.each([
    ['no_phrase', 'CONFIRM_PHRASE_MISSING'],
    ['empty_phrase', 'CONFIRM_PHRASE_MISSING'],
    ['no_expected', 'EXPECTED_FINGERPRINT_MISSING'],
    ['malformed_expected', 'EXPECTED_FINGERPRINT_MISSING'],
    ['mismatch', 'FINGERPRINT_MISMATCH'],
  ])('refuses %s with %s', (name, reason) => {
    expect(out.gates[name]).toBe(reason);
  });
});

describe('workflow keeps the list private', () => {
  test('uploads no artifact, mints no SAS, keeps the container private, and apply runs in the target environment', () => {
    expect(WORKFLOW).not.toMatch(/upload-artifact/);
    expect(WORKFLOW).not.toMatch(/generate-sas|--sas-token|--public-access (blob|container)/);
    expect(WORKFLOW).toMatch(/--public-access off/);
    expect(WORKFLOW).toMatch(/ppbf-pilot-backups/);
    expect(WORKFLOW).toMatch(/d16-test-logins\//);
    expect(WORKFLOW).toMatch(/PPBF_ACCOUNT_CLEANUP_PRIVATE_REPORT_PATH/);
    const applyJob = WORKFLOW.slice(WORKFLOW.indexOf('\n  apply:'), WORKFLOW.indexOf('\n  # Where `report`'));
    expect(applyJob).toMatch(/environment: \$\{\{ inputs\.target \}\}/);
    expect(applyJob).toMatch(/RETIRE TEST LOGINS/);
    const reportJob = WORKFLOW.slice(WORKFLOW.indexOf('\n  report:'), WORKFLOW.indexOf('\n  apply:'));
    expect(reportJob).not.toMatch(/environment:/);
    expect(reportJob).toMatch(/PPBF_ACCOUNT_CLEANUP_APPLY: 'false'/);
    // The list is stored whenever the file exists, including after a refused run.
    expect(reportJob).toMatch(/name: Store The Private Report\n\s+id: store\n\s+if: always\(\)/);
    // The approval page shows what was reviewed.
    expect(WORKFLOW).toMatch(/^run-name: .*inputs\.target.*inputs\.mode.*inputs\.expected_fingerprint/m);
    expect(applyJob).not.toMatch(/steps\.store/);
  });
});
