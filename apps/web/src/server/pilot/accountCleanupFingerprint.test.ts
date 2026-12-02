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
];

let out: {
  retireIds: string[];
  fp: string;
  fpReordered: string;
  fpFewer: string;
  gates: Record<string, string | null>;
  counts: Record<string, number>;
};

beforeAll(() => {
  const script = `
    import {
      planAccountCleanup, planFingerprint, checkApplyGate, reasonCountsByDisposition, APPLY_CONFIRM_PHRASE,
    } from ${JSON.stringify(MODULE_URL)};
    const rows = ${JSON.stringify(ROWS)};
    const plan = planAccountCleanup(rows);
    const fp = planFingerprint(plan.retire);
    const fpReordered = planFingerprint([...plan.retire].reverse());
    const fpFewer = planFingerprint(plan.retire.slice(1));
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
      counts: reasonCountsByDisposition(plan.decisions),
    }));
  `;
  out = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' }));
});

describe('keep list', () => {
  test('ppbf@, Admin@, a named real login, a live athlete login and a gate fixture are never in the retire set', () => {
    expect(out.retireIds.sort()).toEqual(['r-1', 'r-2']);
  });

  test('counts per disposition and reason carry no email and no account id', () => {
    const text = JSON.stringify(out.counts);
    expect(text).not.toMatch(/@|a-admin|a-ppbf|r-1|gate_x/);
    expect(out.counts['retire:INACTIVE_RESIDUE']).toBe(2);
    expect(out.counts['keep:KEEP_LIST']).toBe(1);
    expect(out.counts['keep:PLATFORM_OWNER']).toBe(1);
  });
});

describe('fingerprint and apply gate', () => {
  test('fingerprint is sha256, order-independent, and changes when the set changes', () => {
    expect(out.fp).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(out.fpReordered).toBe(out.fp);
    expect(out.fpFewer).not.toBe(out.fp);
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
  });
});
