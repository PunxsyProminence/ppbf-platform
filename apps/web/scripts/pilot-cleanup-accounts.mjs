#!/usr/bin/env node

/**
 * Reports on, and optionally retires, accounts in pilot.accounts.
 *
 * The owner asked for the account table to be cleaned up: keep the four
 * operational logins named in scripts/lib/account-cleanup-plan.mjs (the
 * platform owner and the gym admins); clear out what is left. What is left is not uniform -- see
 * docs/PLATFORM_EVIDENCE_BASELINE_HANDOFF.md open question 7 -- so this script
 * separates the part that is safe to automate (28 inactive rows left by the July
 * 2026 gate runs) from the part that needs a person (the owner's own login, an
 * outlook identity, a local probe account, a case-collision pair).
 *
 * The policy lives in scripts/lib/account-cleanup-plan.mjs and is unit-tested.
 * This file connects, prints, and writes.
 *
 *   READ-ONLY BY DEFAULT   A plain run opens `begin read only`, so the reporting
 *                          path cannot write even if a later edit to this file
 *                          gets it wrong. PPBF_ACCOUNT_CLEANUP_APPLY=true is the
 *                          only way to a writable transaction.
 *
 *   TARGET GUARD           Refuses unless PPBF_EXPECTED_POSTGRES_HOSTNAME and
 *                          PPBF_EXPECTED_POSTGRES_DATABASE match the connection
 *                          string -- the same contract the migration runners
 *                          use. An agent shell holding a production connection
 *                          string is what put 361 orphaned rows into production;
 *                          see scripts/lib/postgres-write-target.mjs.
 *
 *   SOFT DELETE ONLY       Sets deleted_at, clears active_flag, revokes
 *                          sessions. Hard deletion stays with
 *                          pilot-cleanup-deleted-data.mjs and its retention
 *                          window, which is also the only thing that makes this
 *                          recoverable.
 *
 *   BLAST RADIUS           Refuses if the plan would retire more than
 *                          PPBF_ACCOUNT_CLEANUP_MAX (default 40). The expected
 *                          set is 28. A run that suddenly wants more means the
 *                          keep list, the roles, or the active flags are not
 *                          what this was written against.
 *
 *   ONE TRANSACTION        Account updates, membership updates, session
 *                          revocations and the audit row commit together or not
 *                          at all.
 *
 * Usage:
 *   npm run pilot:cleanup-accounts
 *       Reports every account and its disposition. Writes nothing.
 *
 *   PPBF_ACCOUNT_CLEANUP_APPLY=true npm run pilot:cleanup-accounts
 *       Retires the accounts the report listed as `retire`.
 *
 *   PPBF_ACCOUNT_CLEANUP_ALSO='held-login@example.org,held-account-id'
 *       Confirms held accounts by login email or account id. This is the
 *       "confirming each one" step; there is no flag that confirms them all.
 *
 *   PPBF_ACCOUNT_CLEANUP_ALLOW_ORPHAN_ORGS='audit-test-gym3'
 *       Additionally required to retire the last administrator of an
 *       organization, which leaves that organization with nobody who can
 *       administer it.
 *
 *   TEST PARENTS (D16-WIDEN)  A switched-off test parent is retired only by
 *                          RETIRE_TEST_PARENTS_SQL, after its account, its
 *                          pilot.parents rows and the reached athletes and
 *                          their logins are locked, and only when every
 *                          athlete its cascade reaches is a test record.
 *                          Those athletes and the logins the trigger closes
 *                          with them are in the fingerprint and, by id, in
 *                          the report; anything else withdrawn or closed
 *                          rolls the run back. Retiring one always needs the
 *                          confirm phrase and the reviewed fingerprint.
 */

import fs from 'node:fs';

import { Pool } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';
import {
  ACCOUNTS_READ_SQL,
  ATHLETE_LOGIN_LOCK_SQL,
  CASCADE_ATHLETES_LOCK_SQL,
  CASCADE_CLOSED_LOGINS_SQL,
  CASCADE_LOGINS_LOCK_SQL,
  CASCADE_WITHDRAWN_SQL,
  PARENT_CASCADE_READ_SQL,
  PARENT_ELSEWHERE_READ_SQL,
  PARENT_ROWS_LOCK_SQL,
  RETIRE_ACCOUNTS_INACTIVE_ONLY_SQL,
  RETIRE_ACCOUNTS_SQL,
  RETIRE_TEST_PARENTS_SQL,
  TEST_ID_ORGANIZATION_ID,
  TEST_PARENT_ACCOUNTS_LOCK_SQL,
  checkApplyGate,
  countRetiredReasons,
  maskEmailForRole,
  planAccountCleanup,
  planFingerprint,
  reasonCountsByDisposition,
  testParentCandidateIds,
} from './lib/account-cleanup-plan.mjs';

const connectionString = process.env.AZURE_POSTGRES_CONNECTION_STRING;
if (!connectionString) {
  console.error(JSON.stringify({ event: 'account.cleanup.failed', reason: 'MISSING_CONNECTION_STRING' }));
  process.exit(1);
}

// Caught rather than thrown so that a refusal is one structured line, like every
// other exit here, instead of a stack trace with a connection string in it.
try {
  assertDeclaredWriteTargetFromEnv(connectionString);
} catch (error) {
  console.error(JSON.stringify({
    event: 'account.cleanup.refused',
    reason: error instanceof Error ? error.message : 'UNKNOWN_TARGET_ERROR',
  }));
  process.exit(1);
}

const apply = process.env.PPBF_ACCOUNT_CLEANUP_APPLY === 'true';

const maxRetire = Number.parseInt(process.env.PPBF_ACCOUNT_CLEANUP_MAX ?? '40', 10);
if (!Number.isFinite(maxRetire) || maxRetire < 0) {
  console.error(JSON.stringify({ event: 'account.cleanup.failed', reason: 'INVALID_MAX' }));
  process.exit(1);
}

function parseList(raw) {
  return (raw ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');
}

const alsoRetire = parseList(process.env.PPBF_ACCOUNT_CLEANUP_ALSO);
const allowOrphanOrganizationIds = parseList(process.env.PPBF_ACCOUNT_CLEANUP_ALLOW_ORPHAN_ORGS);

// WORKFLOW PATH (.github/workflows/cleanup-test-logins.yml, CL-D16). With
// PPBF_ACCOUNT_CLEANUP_PRIVATE_REPORT_PATH set, nothing that names an account
// reaches stdout or stderr: the log carries counts, reasons and a fingerprint,
// and the full list is written to that file (the workflow uploads it to a
// private blob). That mode takes no named identities, and apply in it also
// needs the confirm phrase and the fingerprint of the report that was reviewed.
const privateReportPath = process.env.PPBF_ACCOUNT_CLEANUP_PRIVATE_REPORT_PATH ?? '';
const redacted = privateReportPath !== '';

if (redacted && (alsoRetire.length > 0 || allowOrphanOrganizationIds.length > 0)) {
  console.error(JSON.stringify({ event: 'account.cleanup.refused', reason: 'REDACTED_MODE_TAKES_NO_NAMES' }));
  process.exit(1);
}
if (redacted && apply) {
  const early = checkApplyGate({
    confirm: process.env.PPBF_ACCOUNT_CLEANUP_CONFIRM,
    expectedFingerprint: process.env.PPBF_ACCOUNT_CLEANUP_EXPECT_FINGERPRINT,
    fingerprint: null,
  });
  if (early === 'CONFIRM_PHRASE_MISSING' || early === 'EXPECTED_FINGERPRINT_MISSING') {
    console.error(JSON.stringify({ event: 'account.cleanup.refused', reason: early }));
    process.exit(1);
  }
}

const pool = new Pool({ connectionString });

function describe(decision) {
  return {
    account_id: decision.account_id,
    login_email: maskEmailForRole(
      decision.login_email,
      decision.role,
      decision.athlete_record_live === true || (decision.athlete_id ?? '') !== '',
    ),
    role: decision.role,
    organization_id: decision.organization_id,
    organization_status: decision.organization_status ?? null,
    active: decision.active_flag === true,
    disposition: decision.disposition,
    reason: decision.reason,
    // A test parent: the athletes its cascade can reach, and why it is held if
    // it is. Ids only; this goes to the private report or a terminal, never
    // to the workflow log.
    ...(Array.isArray(decision.cascade_athlete_ids)
      ? {
        cascade_athlete_ids: decision.cascade_athlete_ids,
        cascade_athlete_login_ids: decision.cascade_athlete_login_ids,
        cascade_failed_checks: decision.cascade_failed_checks,
      }
      : {}),
  };
}

async function main() {
  const client = await pool.connect();

  try {
    // The dry run's transaction is read only at the database, not merely by
    // convention in this file.
    await client.query(apply ? 'begin' : 'begin read only');
    if (apply) {
      // As the migration runners do: a lock held elsewhere fails this run
      // instead of queueing behind it.
      await client.query("set local lock_timeout = '10s'");
      await client.query("set local statement_timeout = '60s'");
    }

    const accounts = await client.query(ACCOUNTS_READ_SQL);

    // What each switched-off test parent's cascade could reach (D16-WIDEN).
    // A candidate this read does not cover is held, not retired.
    const testParents = testParentCandidateIds(accounts.rows);
    const cascade = testParents.length > 0
      ? await client.query(PARENT_CASCADE_READ_SQL, [testParents])
      : { rows: [] };
    const elsewhere = testParents.length > 0
      ? await client.query(PARENT_ELSEWHERE_READ_SQL, [testParents])
      : { rows: [] };

    const plan = planAccountCleanup(accounts.rows, {
      alsoRetire,
      allowOrphanOrganizationIds,
      parentCascade: {
        checkedAccountIds: testParents,
        rows: cascade.rows,
        elsewhereAccountIds: elsewhere.rows.map((row) => row.account_id),
      },
    });

    // The whole table, with a reason against each row. This is the artifact the
    // owner confirms against, so it prints in full on every run -- including
    // apply runs, where it is the record of what the run was looking at.
    const fingerprint = planFingerprint(plan.retire);

    if (redacted) {
      fs.writeFileSync(privateReportPath, JSON.stringify({
        event: 'account.cleanup.private-report',
        plan_fingerprint: fingerprint,
        total: accounts.rows.length,
        reason_counts: reasonCountsByDisposition(plan.decisions),
        cascade_athletes_reachable: plan.cascadeAthleteIds.length,
        cascade_athlete_logins_closed_with_them: plan.cascadeAthleteLoginIds.length,
        accounts: plan.decisions.map(describe),
      }, null, 2), { mode: 0o600 });
      console.log(JSON.stringify({
        event: 'account.cleanup.plan',
        apply,
        total: accounts.rows.length,
        plan_fingerprint: fingerprint,
        reason_counts: reasonCountsByDisposition(plan.decisions),
        cascade_athletes_reachable: plan.cascadeAthleteIds.length,
        cascade_athlete_logins_closed_with_them: plan.cascadeAthleteLoginIds.length,
        note: 'the list of accounts is in the private report only',
      }));
    } else console.log(JSON.stringify({
      event: 'account.cleanup.plan',
      apply,
      total: accounts.rows.length,
      plan_fingerprint: fingerprint,
      counts: {
        keep: plan.keep.length,
        hold: plan.hold.length,
        retire: plan.retire.length,
        already_soft_deleted: plan.alreadySoftDeleted.length,
        gate_fixture_skipped: plan.gateFixtures.length,
        live_athlete_login_skipped: plan.liveAthleteLogins.length,
        cascade_athletes_reachable: plan.cascadeAthleteIds.length,
        cascade_athlete_logins_closed_with_them: plan.cascadeAthleteLoginIds.length,
      },
      accounts: plan.decisions.map(describe),
    }, null, 2));

    // The staging gate's own accounts. Listed on their own, on every run, so a
    // reader can see they were passed over on purpose and not missed.
    if (!redacted && plan.gateFixtures.length > 0) {
      console.log(JSON.stringify({
        event: 'account.cleanup.gate-fixtures-skipped',
        note: 'staging-gate fixtures (account_id starts with gate_) are never retired; the gate signs in as them',
        accounts: plan.gateFixtures.map(describe),
      }));
    }

    // Logins with a live athlete record behind them. Listed for the same
    // reason: retiring one would leave a child's record held by a deleted
    // login, so they are passed over on purpose.
    if (!redacted && plan.liveAthleteLogins.length > 0) {
      console.log(JSON.stringify({
        event: 'account.cleanup.live-athlete-logins-skipped',
        note: 'logins with a live athlete record behind them are never retired here; deactivate one in the app instead',
        accounts: plan.liveAthleteLogins.map(describe),
      }));
    }

    // Two rows sharing a login email once case is folded. Reported separately
    // because the plan above shows them as `keep` -- correctly, since nothing
    // should happen to them -- and that alone would not tell the owner a
    // duplicate exists. Resolving it is a rename or a merge, not a retirement,
    // so this is a notice rather than a refusal.
    if (!redacted && plan.collisions.length > 0) {
      console.log(JSON.stringify({
        event: 'account.cleanup.login-email-collision',
        note: 'these rows share a login email once case is folded; nothing was done to them',
        accounts: plan.collisions.map(describe),
      }));
    }

    if (plan.unmatchedNames.length > 0) {
      await client.query('rollback');
      console.error(JSON.stringify({
        event: 'account.cleanup.refused',
        reason: 'NAMED_IDENTITY_NOT_FOUND',
        names: plan.unmatchedNames,
      }));
      process.exitCode = 1;
      return;
    }

    if (plan.refusedNames.length > 0) {
      await client.query('rollback');
      console.error(JSON.stringify({
        event: 'account.cleanup.refused',
        reason: 'NAMED_IDENTITY_IS_PROTECTED',
        accounts: plan.refusedNames,
      }));
      process.exitCode = 1;
      return;
    }

    // A named account that stayed on hold means a guard the name does not lift
    // -- a parent, or a last admin whose organization is not in the orphan
    // allowance. Loud, because the operator asked for something that did not
    // happen.
    if (plan.blockedNames.length > 0) {
      await client.query('rollback');
      console.error(JSON.stringify({
        event: 'account.cleanup.refused',
        reason: 'NAMED_IDENTITY_STILL_GUARDED',
        accounts: plan.blockedNames,
      }));
      process.exitCode = 1;
      return;
    }

    if (plan.retire.length > maxRetire) {
      await client.query('rollback');
      console.error(JSON.stringify({
        event: 'account.cleanup.refused',
        reason: 'BLAST_RADIUS_EXCEEDED',
        retire: plan.retire.length,
        max: maxRetire,
      }));
      process.exitCode = 1;
      return;
    }

    // Retiring a test parent runs the cascade over minors' records, so it
    // always needs the reviewed fingerprint, in either path.
    if (apply && (redacted || plan.retire.some((decision) => decision.role === 'parent'))) {
      const refusal = checkApplyGate({
        confirm: process.env.PPBF_ACCOUNT_CLEANUP_CONFIRM,
        expectedFingerprint: process.env.PPBF_ACCOUNT_CLEANUP_EXPECT_FINGERPRINT,
        fingerprint,
      });
      if (refusal !== null) {
        await client.query('rollback');
        console.error(JSON.stringify({ event: 'account.cleanup.refused', reason: refusal }));
        process.exitCode = 1;
        return;
      }
    }

    if (!apply) {
      await client.query('rollback');
      console.log(JSON.stringify({
        event: 'account.cleanup.dry-run',
        retire: plan.retire.length,
        hold: plan.hold.length,
        note: 'set PPBF_ACCOUNT_CLEANUP_APPLY=true to retire the listed accounts',
      }));
      return;
    }

    if (plan.retire.length === 0) {
      await client.query('rollback');
      console.log(JSON.stringify({ event: 'account.cleanup.completed', retired: 0, sessions_revoked: 0 }));
      return;
    }

    const ids = plan.retire.map((decision) => decision.account_id);

    // Waits out any intake promotion of these athletes, so the retire below
    // sees what it wrote (lib/account-cleanup-plan.mjs says why).
    await client.query(ATHLETE_LOGIN_LOCK_SQL, [ids]);

    // Test parents go through their own statement; every other row through
    // the statement that refuses all parents.
    const parentRetire = plan.retire.filter((decision) => decision.role === 'parent');
    const otherRetire = plan.retire.filter((decision) => decision.role !== 'parent');
    const parentIds = parentRetire.map((decision) => decision.account_id);

    // Nothing RETIRE_TEST_PARENTS_SQL checks can change before the trigger
    // acts on it (the order and the reason are with the SQL).
    if (parentIds.length > 0) {
      await client.query(TEST_PARENT_ACCOUNTS_LOCK_SQL, [parentIds]);
      await client.query(PARENT_ROWS_LOCK_SQL, [parentIds]);
      await client.query(CASCADE_ATHLETES_LOCK_SQL, [plan.cascadeAthleteIds]);
      await client.query(CASCADE_LOGINS_LOCK_SQL, [plan.cascadeAthleteIds]);
    }

    // The statement and the reason for each of its guards are in
    // lib/account-cleanup-plan.mjs, where a real-database test runs it.
    // The workflow path retires only inactive rows (it names nobody), so its
    // statement also refuses a login that turned active after the read.
    const retired = await client.query(
      redacted ? RETIRE_ACCOUNTS_INACTIVE_ONLY_SQL : RETIRE_ACCOUNTS_SQL,
      [otherRetire.map((decision) => decision.account_id), otherRetire.map((decision) => decision.athlete_id ?? null)],
    );

    // Fires pilot.cascade_parent_deletion for each parent it retires; the
    // statement re-checks every athlete that can reach against the plan.
    const parentRows = parentIds.length > 0
      ? (await client.query(RETIRE_TEST_PARENTS_SQL, [parentIds, plan.cascadeAthleteIds])).rows
      : [];

    // Only the rows the statements above actually retired go on to lose their
    // memberships and sessions, so a row their guards refused is left whole.
    const retiredIds = [...retired.rows, ...parentRows].map((row) => row.account_id);

    // What the trigger did, read back. Anything outside what was reviewed
    // undoes the whole run.
    const withdrawn = (await client.query(CASCADE_WITHDRAWN_SQL)).rows;
    const closedLoginIds = (await client.query(CASCADE_CLOSED_LOGINS_SQL, [retiredIds])).rows
      .map((row) => row.account_id);
    if (withdrawn.some((row) => row.organization_id !== TEST_ID_ORGANIZATION_ID
        || !plan.cascadeAthleteIds.includes(row.athlete_id))
      || closedLoginIds.some((id) => !plan.cascadeAthleteLoginIds.includes(id))) {
      await client.query('rollback');
      console.error(JSON.stringify({ event: 'account.cleanup.refused', reason: 'CASCADE_OUTSIDE_THE_REVIEWED_SET' }));
      process.exitCode = 1;
      return;
    }
    const withdrawnAthleteIds = withdrawn.map((row) => row.athlete_id);

    // Memberships are a separate table with its own active_flag; leaving them
    // active would keep a retired account listed as staff of its organization.
    await client.query(
      `update pilot.organization_memberships
          set active_flag = false,
              updated_at = now()
        where account_id = any($1::text[])
          and active_flag = true`,
      [[...retiredIds, ...closedLoginIds]],
    );

    const revoked = await client.query(
      `update pilot.session_tokens
          set revoked_at = now()
        where account_id = any($1::text[])
          and revoked_at is null
        returning token_hash`,
      [retiredIds],
    );

    // organization_id is null: this run spans organizations, and the column is a
    // foreign key to a single one.
    await client.query(
      `insert into pilot.audit_events (event_type, organization_id, entity_type, entity_id, details)
       values ($1, null, 'account_cleanup', 'system', $2)`,
      [
        'data_deletion_initiated',
        JSON.stringify({
          retired_account_ids: retiredIds,
          retired_count: retiredIds.length,
          sessions_revoked: revoked.rows.length,
          held_count: plan.hold.length,
          // Counted over the rows actually retired, so the reasons always add
          // up to retired_count even if a SQL guard refused a planned row.
          reasons: countRetiredReasons(plan.retire, retiredIds),
          confirmed_identities: alsoRetire,
          orphan_organizations_allowed: allowOrphanOrganizationIds,
          cascade_athlete_ids_withdrawn: withdrawnAthleteIds,
          cascade_athlete_login_ids_closed: closedLoginIds,
        }),
      ],
    );

    await client.query('commit');

    console.log(JSON.stringify({
      event: 'account.cleanup.completed',
      retired: retiredIds.length,
      sessions_revoked: revoked.rows.length,
      held: plan.hold.length,
      cascade_athletes_withdrawn: withdrawnAthleteIds.length,
      cascade_athlete_logins_closed: closedLoginIds.length,
    }));
  } catch (error) {
    await client.query('rollback').catch(() => {});
    // Identifier only: this runs against a database of minors' records and its
    // output goes to a terminal or a CI log.
    console.error(JSON.stringify({
      event: 'account.cleanup.failed',
      reason: error instanceof Error ? error.name : 'UnknownError',
      code: error && typeof error === 'object' && 'code' in error ? String(error.code) : undefined,
    }));
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

await main();
