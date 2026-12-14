// Decides, for every row in pilot.accounts, whether it is kept, held for the
// owner's confirmation, or retired.
//
// WHY THIS IS A SEPARATE, PURE MODULE
//
// The handoff that produced this work
// (docs/PLATFORM_EVIDENCE_BASELINE_HANDOFF.md, open question 7) ends with
// "Do not delete accounts without confirming each one." The confirming is the
// hard part, not the deleting: the production account table holds the platform
// owner, two gym admins, the owner's own active login, an outlook identity, a
// local probe account, a Danielle@/danielle@ case-collision pair, and 28
// inactive rows left behind by the July gate runs. A single SQL predicate
// cannot tell those apart, and a predicate that got it wrong would take the
// owner's own way back in with it.
//
// So the decision lives here, as a pure function over rows with no database and
// no clock, and accountCleanupPlan.test.ts asserts each rule against fixtures
// that mirror the real table. The runner
// (scripts/pilot-cleanup-accounts.mjs) does the connecting, the printing and
// the writing, and holds no policy of its own.
//
// NOTHING HERE HARD-DELETES. "Retire" means soft delete: deleted_at set,
// active_flag cleared, sessions revoked. That is deliberate on two counts --
// most of the ~30 tables referencing pilot.accounts(account_id) do so WITHOUT
// `on delete cascade`, so a hard delete would either fail on a foreign key or
// null out audit history; and pilot-cleanup-deleted-data.mjs already owns hard
// deletion, after a retention window, with its own guards.

import { createHash } from 'node:crypto';

/**
 * The four identities the owner wants to survive the cleanup.
 *
 * `coach@` is on the list as "possibly" in the handoff. It is kept here rather
 * than retired, because keeping an account the owner turns out not to want
 * costs one more line in a later run, and retiring one they did want costs a
 * restore.
 */
export const KEEP_LOGIN_EMAILS = Object.freeze([
  'admin@punxsyprominence.org',
  'ppbf@punxsyprominence.org',
  'danielle@punxsyprominence.org',
  'coach@punxsyprominence.org',
]);

/**
 * Identities that are active, are not on the keep list, and that the owner has
 * not ruled on. They are never retired by a plain run -- naming one in
 * `alsoRetire` is what "confirming each one" looks like at the command line.
 */
export const HOLD_IDENTITIES = Object.freeze([
  // The owner's own active organization_admin of audit-test-gym3.
  'neeko@punxsyprominence.org',
  'jason.c.neale@outlook.com',
  'admin-local-probe',
]);

/**
 * Account ids the staging gate provisions for itself (gate_shadow_athlete,
 * gate_probe_coach, ...; .github/workflows/deploy-staging.yml).
 *
 * The gate leaves gate_shadow_athlete inactive after every run
 * (--deactivate-athlete), which is exactly what rule 10 below retires -- and the
 * gate cannot sign in as a fixture whose deleted_at is set. The owner's ruling
 * (OD-2026-09-30-004 d4, option A) is that the cleanup skips these ids under
 * every rule, not only rule 10.
 */
export const GATE_FIXTURE_ID_PREFIX = 'gate_';

/**
 * Reads every account with what the planner needs to rule on it.
 *
 * `athlete_record_live` is the one thing here that is not a column of
 * pilot.accounts: whether a live pilot.athletes row (same organization, same
 * athlete_id, deleted_at null) stands behind the login. The planner cannot
 * work that out from the account row, so the read hands it over as a boolean
 * -- false both when the account has no athlete_id and when the athlete row is
 * missing or marked deleted.
 */
export const ACCOUNTS_READ_SQL = `select a.account_id,
              a.login_email,
              a.role,
              a.organization_id,
              a.is_platform_owner,
              a.athlete_id,
              a.active_flag,
              a.deleted_at,
              o.status as organization_status,
              (t.athlete_id is not null and t.deleted_at is null) as athlete_record_live
         from pilot.accounts a
         left join pilot.organizations o on o.organization_id = a.organization_id
         left join pilot.athletes t
                on t.organization_id = a.organization_id
               and t.athlete_id = a.athlete_id
        order by a.organization_id, a.role, a.login_email nulls last, a.account_id`;

/**
 * Retires the planned accounts ($1 = account ids; $2 = the athlete_id the
 * read returned for each, in the same order, null where it had none).
 *
 * Every clause after the first restates a guarantee the planner already
 * makes. They are here because this is the statement that writes, and a WHERE
 * clause is cheaper than trusting that no future edit to the planner ever lets
 * one of these through:
 *   - `role <> 'parent'`: this statement can fire
 *     pilot.cascade_parent_deletion across minors' records.
 *   - `deleted_at is null`: re-stamping would restart a retention clock.
 *   - not a gate fixture (`\_` is a literal underscore).
 *   - no live athlete record behind the login: a deleted login keeps its hold
 *     on (organization_id, athlete_id), so the child could not be given
 *     another one.
 *   - the athlete_id is still the one the plan read. ATHLETE_LOGIN_LOCK_SQL
 *     takes no key for a login with no athlete_id, and intake can link such a
 *     login to a new athlete after its record commits. If this statement
 *     waited on that row, PostgreSQL re-checks the row's new version but runs
 *     the `not exists` on this statement's older snapshot, which cannot see
 *     the new record; this clause refuses the changed row instead.
 */
function retireAccountsSql(extraGuard) {
  return `update pilot.accounts
          set deleted_at = now(),
              active_flag = false,
              updated_at = now()
        where account_id = any($1::text[])
          and athlete_id is not distinct from ($2::text[])[array_position($1::text[], account_id)]
          and role <> 'parent'
          and deleted_at is null
          and account_id not ilike 'gate\\_%'
          and not exists (
            select 1
              from pilot.athletes t
             where t.organization_id = pilot.accounts.organization_id
               and t.athlete_id = pilot.accounts.athlete_id
               and t.deleted_at is null
          )${extraGuard}
        returning account_id`;
}

export const RETIRE_ACCOUNTS_SQL = retireAccountsSql('');

/**
 * The same statement, refusing any row that is active when it runs. The
 * workflow path (CL-D16) retires only inactive rows and names nobody, so a
 * login a gym admin switches back on between the read and this update is left
 * whole. RETIRE_ACCOUNTS_SQL does not carry this guard because a named
 * retirement of an active account is a deliberate act of the CLI path.
 */
export const RETIRE_ACCOUNTS_INACTIVE_ONLY_SQL = retireAccountsSql(`
          and active_flag = false`);

/**
 * Takes the athlete-login lock for every planned login that holds an athlete
 * id ($1 = account ids), on the cleanup's transaction, before
 * RETIRE_ACCOUNTS_SQL runs.
 *
 * Intake's promotion takes the same key (lockAthleteLoginForIntake in
 * src/server/pilot/intake.ts) around its checks and its athlete write. Without
 * a lock on both sides, intake could find the login not yet deleted while the
 * cleanup found no athlete record yet, and the two together left a live
 * athlete record held by a deleted login. Holding it here, the retire
 * statement runs after any promotion of that athlete has committed, and its
 * `not exists` guard sees the record. Keys are taken in hash order, so two
 * cleanups never wait on each other in a cycle; the cleanup holds no row lock
 * while it waits, so it cannot deadlock with intake either.
 */
export const ATHLETE_LOGIN_LOCK_SQL = `select pg_advisory_xact_lock(k.key)
         from (
           select distinct hashtext('ppbf.athlete-login:' || a.organization_id || ':' || a.athlete_id) as key
             from pilot.accounts a
            where a.account_id = any($1::text[])
              and a.athlete_id is not null
            order by key
         ) k`;

/** Roles that can administer an organization, for the last-admin guard. */
const ADMIN_ROLES = Object.freeze(['platform_owner', 'organization_admin', 'admin']);

export const DISPOSITIONS = Object.freeze(['keep', 'hold', 'retire', 'skip']);

function normalize(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

/**
 * An account matches a named identity by login email (case-insensitively, which
 * is how pilot_accounts_login_email_uq indexes it) or by account_id.
 *
 * Both, because the Danielle@/danielle@ pair cannot be told apart by email --
 * naming that one has to go through the account_id.
 */
function matchesIdentity(row, identities) {
  const email = normalize(row.login_email);
  const accountId = normalize(row.account_id);
  return identities.some((identity) => {
    const wanted = normalize(identity);
    return wanted !== '' && (wanted === email || wanted === accountId);
  });
}

/** Organization ids the staging gate creates (gate_org_default, ...). */
const GATE_ORG_ID_PREFIX = 'gate_';

/**
 * A live gym: an active organization that is not a gate-run organization. An
 * unknown status (no organization row) is not live.
 */
export function isLiveGym(row) {
  return row.organization_status === 'active'
    && !normalize(row.organization_id).startsWith(GATE_ORG_ID_PREFIX);
}

/** Case-folded, so a differently cased gate id is still skipped rather than retired. */
export function isGateFixture(row) {
  return normalize(row.account_id).startsWith(GATE_FIXTURE_ID_PREFIX);
}

function hasAthleteLink(row) {
  return row.athlete_id !== null && row.athlete_id !== undefined && row.athlete_id !== '';
}

function isSoftDeleted(row) {
  return row.deleted_at !== null && row.deleted_at !== undefined;
}

// ---------------------------------------------------------------------------
// D16-WIDEN: the switched-off test logins the 2026-12-03 production report
// held (Jason, D16: "Remove all test logins", OD-2026-10-08-009; 2026-12-03,
// after report run 47228606322: "A, widen then apply"; App Overwatch's GO on
// #2399, Q1 A). They sit in ppbf-default-org, which isLiveGym counts as live,
// so rule 10 held them; parents were held by rule 4.
// ---------------------------------------------------------------------------

/** The organization those test logins sit in (the lane brief). */
export const TEST_ID_ORGANIZATION_ID = 'ppbf-default-org';

/**
 * Account ids of those test logins, by the role each was seen with. Every
 * pattern is anchored at both ends, case-sensitive, and varies only in ASCII
 * digits, with the digit counts of the ids in the report (shadow_guardian_:
 * the brief gave no count). Nothing here is a catch-all and nothing is matched
 * against an email. accountCleanupTestIds.test.ts pins the near misses.
 */
export const TEST_ID_PATTERNS = Object.freeze({
  organization_admin: Object.freeze([
    /^loginfix_admin_[0-9]{6}$/,
    /^org_admin_shadow$/,
    /^phase4_admin_[0-9]{6}$/,
    /^postdeploy_admin_[0-9]{6}$/,
  ]),
  platform_owner: Object.freeze([
    /^admin_001$/,
    /^browser_admin_[0-9]{14}$/,
    /^phase4_owner_[0-9]{6}$/,
    /^platform_owner_001$/,
    /^platform_owner_[0-9]{10}$/,
    /^po_phase3_[0-9]{14}$/,
    /^po_phase3gate_[0-9]{14}$/,
    /^po_phase3role_[0-9]{14}$/,
    /^postdeploy_owner_[0-9]{6}$/,
    /^stress_admin_([0-9]{10}|[0-9]{13})$/,
  ]),
  parent: Object.freeze([
    /^guardian_shadow$/,
    /^shadow_guardian_[0-9]+$/,
  ]),
});

/**
 * TEST_ID_PATTERNS.parent as one PostgreSQL regular expression, for the retire
 * statement. Newline is an ordinary character in a PostgreSQL ARE unless asked
 * otherwise, so `$` is the end of the string, as in JavaScript; the .pg suite
 * checks the two agree.
 */
export const TEST_PARENT_ID_SQL_PATTERN = '^(guardian_shadow|shadow_guardian_[0-9]+)$';

function hasLoginEmail(row) {
  return normalize(row.login_email) !== '';
}

/** The account id matches a test-id pattern of the account's own role. */
export function matchesTestIdPattern(row) {
  if (typeof row.account_id !== 'string' || typeof row.role !== 'string') return false;
  if (!Object.hasOwn(TEST_ID_PATTERNS, row.role)) return false;
  return TEST_ID_PATTERNS[row.role].some((pattern) => pattern.test(row.account_id));
}

/**
 * A test login nobody can use: switched off, no login email, no athlete link,
 * in the test organization, its id a test id of its role. Each condition only
 * narrows. It cannot match the staging gate's admin fixture, which the
 * provisioner keeps switched on with a login email.
 */
export function isSwitchedOffTestLogin(row) {
  return row.active_flag === false
    && !hasLoginEmail(row)
    && !hasAthleteLink(row)
    && row.organization_id === TEST_ID_ORGANIZATION_ID
    && matchesTestIdPattern(row);
}

/**
 * Parents that reach rule 4 as switched-off test logins: the account ids
 * PARENT_CASCADE_READ_SQL is run for. Every condition of rules 1 to 3 that
 * could stop the row first is restated, stricter where it differs (a boolean
 * `false` athlete record state), and the hold list is left out.
 */
export function testParentCandidateIds(rows) {
  return rows
    .filter((row) => row.role === 'parent'
      && isSwitchedOffTestLogin(row)
      && !isSoftDeleted(row)
      && !isGateFixture(row)
      && row.athlete_record_live === false
      && row.is_platform_owner !== true
      && !matchesIdentity(row, KEEP_LOGIN_EMAILS)
      && !matchesIdentity(row, HOLD_IDENTITIES))
    .map((row) => row.account_id);
}

/**
 * For each candidate parent account ($1), every live athlete its cascade can
 * reach: pilot.cascade_parent_deletion's own join (same organization,
 * guardian_links through pilot.parents), without its "last guardian" filter,
 * so this is a superset of what the trigger can withdraw. For each athlete:
 * the accounts of every guardian record holding it, whether one has no
 * account, whether one of its own logins (same organization and athlete_id,
 * not deleted) is switched on or carries an email, and the logins the trigger
 * would close with it (role athlete). Ids and flags only: no name, phone or
 * email is read.
 */
export const PARENT_CASCADE_READ_SQL = `select distinct
              a.account_id as parent_account_id,
              t.organization_id as athlete_organization_id,
              t.athlete_id,
              coalesce((
                select array_agg(l.account_id order by l.account_id)
                  from pilot.accounts l
                 where l.organization_id = t.organization_id
                   and l.athlete_id = t.athlete_id
                   and l.role = 'athlete'
                   and l.deleted_at is null
              ), '{}'::text[]) as athlete_login_account_ids,
              coalesce((
                select array_agg(distinct op.account_id order by op.account_id)
                  from pilot.guardian_links ol
                  join pilot.parents op
                    on op.organization_id = ol.organization_id
                   and op.parent_id = ol.parent_id
                 where ol.organization_id = t.organization_id
                   and ol.athlete_id = t.athlete_id
                   and op.account_id is not null
              ), '{}'::text[]) as guardian_account_ids,
              exists (
                select 1
                  from pilot.guardian_links ol
                  join pilot.parents op
                    on op.organization_id = ol.organization_id
                   and op.parent_id = ol.parent_id
                 where ol.organization_id = t.organization_id
                   and ol.athlete_id = t.athlete_id
                   and op.account_id is null
              ) as has_accountless_guardian,
              exists (
                select 1
                  from pilot.accounts l
                 where l.organization_id = t.organization_id
                   and l.athlete_id = t.athlete_id
                   and l.deleted_at is null
                   and l.active_flag is distinct from false
              ) as athlete_login_switched_on,
              exists (
                select 1
                  from pilot.accounts l
                 where l.organization_id = t.organization_id
                   and l.athlete_id = t.athlete_id
                   and l.deleted_at is null
                   and coalesce(btrim(l.login_email), '') <> ''
              ) as athlete_login_has_email
         from pilot.accounts a
         join pilot.parents p
           on p.organization_id = a.organization_id
          and p.account_id = a.account_id
         join pilot.guardian_links gl
           on gl.organization_id = p.organization_id
          and gl.parent_id = p.parent_id
         join pilot.athletes t
           on t.organization_id = gl.organization_id
          and t.athlete_id = gl.athlete_id
          and t.deleted_at is null
        where a.account_id = any($1::text[])
        order by 1, 3`;

/**
 * Candidates ($1) that also hold a guardian record in another organization.
 * The cascade never reaches it, but the retention purge later deletes every
 * pilot.parents row of the account, links and all
 * (pilot-cleanup-deleted-data.mjs), so such a parent is held.
 */
export const PARENT_ELSEWHERE_READ_SQL = `select distinct p.account_id
         from pilot.parents p
         join pilot.accounts a on a.account_id = p.account_id
        where p.account_id = any($1::text[])
          and p.organization_id <> a.organization_id
        order by 1`;

/** isSwitchedOffTestLogin for a parent, restated in SQL over `alias`, plus not deleted and not a gate fixture. */
function testParentSql(alias) {
  return `${alias}.role = 'parent'
            and ${alias}.organization_id = '${TEST_ID_ORGANIZATION_ID}'
            and ${alias}.account_id ~ '${TEST_PARENT_ID_SQL_PATTERN}'
            and ${alias}.active_flag = false
            and ${alias}.deleted_at is null
            and coalesce(btrim(${alias}.login_email), '') = ''
            and ${alias}.athlete_id is null
            and ${alias}.account_id not ilike 'gate\\_%'`;
}

/**
 * The locks taken, in this order, before RETIRE_TEST_PARENTS_SQL, so nothing
 * it checked can change before the trigger acts on it. A foreign key insert
 * or update takes a key-share lock on the row it points at, which FOR UPDATE
 * blocks:
 *  1. the parent accounts ($1): no pilot.parents row can be inserted or
 *     re-pointed at one;
 *  2. their pilot.parents rows ($1): no new guardian_links row to one;
 *  3. the reviewed athletes ($1 = cascadeAthleteIds), in the trigger's order;
 *  4. those athletes' logins ($1 = cascadeAthleteIds): none can be switched
 *     on or given an email. A login created meanwhile is caught after the
 *     statement (CASCADE_CLOSED_LOGINS_SQL).
 */
export const TEST_PARENT_ACCOUNTS_LOCK_SQL = `select 1 as locked
         from pilot.accounts a
        where a.account_id = any($1::text[])
        order by a.account_id
          for update`;

export const PARENT_ROWS_LOCK_SQL = `select 1 as locked
         from pilot.parents p
        where p.account_id = any($1::text[])
        order by p.organization_id, p.parent_id
          for update`;

export const CASCADE_ATHLETES_LOCK_SQL = `select 1 as locked
         from pilot.athletes t
        where t.organization_id = '${TEST_ID_ORGANIZATION_ID}'
          and t.athlete_id = any($1::text[])
        order by t.athlete_id
          for update`;

export const CASCADE_LOGINS_LOCK_SQL = `select 1 as locked
         from pilot.accounts l
        where l.organization_id = '${TEST_ID_ORGANIZATION_ID}'
          and l.athlete_id = any($1::text[])
          and l.deleted_at is null
        order by l.account_id
          for update`;

/**
 * The only statement that retires a parent ($1 = parent account ids; $2 = the
 * athlete ids the plan read as reachable from them). RETIRE_ACCOUNTS_SQL keeps
 * refusing every parent. This restates the planner's whole rule, because
 * setting deleted_at fires pilot.cascade_parent_deletion across minors'
 * records: a test parent (testParentSql), no guardian record in another
 * organization, and no live athlete reachable from it that is outside $2,
 * held by a guardian record with no account or by an account that is not a
 * test parent named in $1, or has a login of its own that is switched on,
 * carries an email or is a gate fixture. If a parent named in $1 is refused
 * here, a child it shares stays: the trigger spares a child another live
 * guardian holds. `coalesce(.., false)` so a null in either array refuses.
 */
export const RETIRE_TEST_PARENTS_SQL = `update pilot.accounts acct
          set deleted_at = now(),
              active_flag = false,
              updated_at = now()
        where acct.account_id = any($1::text[])
          and ${testParentSql('acct')}
          and not exists (
            select 1
              from pilot.parents xp
             where xp.account_id = acct.account_id
               and xp.organization_id <> acct.organization_id
          )
          and not exists (
            select 1
              from pilot.parents p
              join pilot.guardian_links gl
                on gl.organization_id = p.organization_id
               and gl.parent_id = p.parent_id
              join pilot.athletes t
                on t.organization_id = gl.organization_id
               and t.athlete_id = gl.athlete_id
               and t.deleted_at is null
             where p.organization_id = acct.organization_id
               and p.account_id = acct.account_id
               and (
                 not coalesce(t.athlete_id = any($2::text[]), false)
                 or exists (
                   select 1
                     from pilot.guardian_links ol
                     join pilot.parents op
                       on op.organization_id = ol.organization_id
                      and op.parent_id = ol.parent_id
                     left join pilot.accounts oa
                       on oa.account_id = op.account_id
                    where ol.organization_id = t.organization_id
                      and ol.athlete_id = t.athlete_id
                      and not coalesce(oa.account_id = any($1::text[]) and ${testParentSql('oa')}, false)
                 )
                 or exists (
                   select 1
                     from pilot.accounts l
                    where l.organization_id = t.organization_id
                      and l.athlete_id = t.athlete_id
                      and l.deleted_at is null
                      and (l.active_flag is distinct from false
                           or coalesce(btrim(l.login_email), '') <> ''
                           or l.account_id ilike 'gate\\_%')
                 )
               )
          )
        returning acct.account_id`;

/**
 * Every athlete withdrawn in this transaction, in any organization: the
 * trigger stamps one with the parent's own deleted_at, which is now(). The
 * runner rolls back if one is outside the reviewed set.
 */
export const CASCADE_WITHDRAWN_SQL = `select organization_id, athlete_id
         from pilot.athletes
        where deleted_at = now()
        order by organization_id, athlete_id`;

/**
 * Every account deleted in this transaction other than those the retire
 * statements returned ($1): the athlete logins the trigger closed. The runner
 * rolls back if one is not a login the plan listed.
 */
export const CASCADE_CLOSED_LOGINS_SQL = `select account_id
         from pilot.accounts
        where deleted_at = now()
          and not (account_id = any($1::text[]))
        order by account_id`;

/**
 * The checks of App Overwatch's Q1 A one reached athlete fails; none means it
 * is a test record. `retiring` is the set of test parents still in the running.
 */
function failedTestRecordChecks(link, retiring) {
  const failed = [];
  if (link.athlete_organization_id !== TEST_ID_ORGANIZATION_ID) failed.push('ATHLETE_NOT_IN_TEST_ORGANIZATION');
  const guardians = link.guardian_account_ids;
  if (link.has_accountless_guardian !== false
    || !Array.isArray(guardians)
    || !guardians.includes(link.parent_account_id)
    || !guardians.every((id) => typeof id === 'string' && retiring.has(id))) {
    failed.push('HELD_BY_A_NON_TEST_GUARDIAN');
  }
  if (link.athlete_login_switched_on !== false || link.athlete_login_has_email !== false) {
    failed.push('ATHLETE_LOGIN_IN_USE');
  }
  // The trigger would close a staging-gate fixture login, which the gate
  // provisioner then refuses to run over.
  if (!Array.isArray(link.athlete_login_account_ids)
    || link.athlete_login_account_ids.some((id) => typeof id !== 'string' || isGateFixture({ account_id: id }))) {
    failed.push('ATHLETE_LOGIN_IS_GATE_FIXTURE');
  }
  return failed;
}

/**
 * Per candidate parent the cascade read covered: the athlete ids it reaches
 * and the checks they fail. A candidate it did not cover gets no entry.
 *
 * A child shared by two test parents must be held only by parents that are
 * themselves retiring, so the set is narrowed until it stops changing: a
 * parent held for one child no longer counts as a test guardian of another.
 * RETIRE_TEST_PARENTS_SQL asks only that each holder be named in $1, which is
 * this set.
 */
function cascadeVerdicts(candidateIds, parentCascade) {
  const verdicts = new Map();
  if (parentCascade === null || typeof parentCascade !== 'object') return verdicts;
  const checked = new Set(Array.isArray(parentCascade.checkedAccountIds) ? parentCascade.checkedAccountIds : []);
  const links = Array.isArray(parentCascade.rows) ? parentCascade.rows : [];
  // Absent means not read: every candidate is then held.
  const elsewhere = Array.isArray(parentCascade.elsewhereAccountIds) ? new Set(parentCascade.elsewhereAccountIds) : null;
  for (const id of candidateIds) {
    if (!checked.has(id)) continue;
    const verdict = { athleteIds: new Set(), loginIds: new Set(), failed: new Set(), links: [] };
    if (elsewhere === null) verdict.failed.add('GUARDIAN_RECORDS_ELSEWHERE_NOT_READ');
    else if (elsewhere.has(id)) verdict.failed.add('GUARDIAN_RECORD_IN_ANOTHER_ORGANIZATION');
    verdicts.set(id, verdict);
  }
  for (const link of links) {
    const verdict = link && typeof link === 'object' ? verdicts.get(link.parent_account_id) : undefined;
    if (verdict === undefined) continue;
    if (typeof link.athlete_id !== 'string' || link.athlete_id === '') {
      verdict.failed.add('ATHLETE_ID_MISSING');
      continue;
    }
    verdict.athleteIds.add(link.athlete_id);
    for (const id of Array.isArray(link.athlete_login_account_ids) ? link.athlete_login_account_ids : []) {
      if (typeof id === 'string') verdict.loginIds.add(id);
    }
    verdict.links.push(link);
  }

  let changed = true;
  while (changed) {
    changed = false;
    const retiring = new Set([...verdicts].filter(([, verdict]) => verdict.failed.size === 0).map(([id]) => id));
    for (const id of retiring) {
      const verdict = verdicts.get(id);
      for (const link of verdict.links) {
        for (const check of failedTestRecordChecks(link, retiring)) verdict.failed.add(check);
      }
      if (verdict.failed.size > 0) changed = true;
    }
  }
  return verdicts;
}

/**
 * Login emails shared by more than one row once case is folded.
 *
 * The unique index makes this impossible to create today, which is exactly why
 * the existing pair matters: it predates the index, so it is data no constraint
 * will resolve and no automated rule should guess at.
 */
function findCaseCollisions(rows) {
  const byEmail = new Map();
  for (const row of rows) {
    const email = normalize(row.login_email);
    if (email === '') continue;
    if (!byEmail.has(email)) byEmail.set(email, []);
    byEmail.get(email).push(row);
  }

  const collisions = new Set();
  for (const [, group] of byEmail) {
    if (group.length < 2) continue;
    for (const row of group) collisions.add(row.account_id);
  }
  return collisions;
}

/**
 * Account ids that are the last remaining administrator of their organization.
 *
 * Retiring one leaves a gym with no one who can administer it, which is a
 * different and larger act than clearing test residue. Soft-deleted and
 * inactive rows do not count as cover, because neither can sign in.
 */
function findLastAdmins(rows) {
  const adminCountByOrg = new Map();
  for (const row of rows) {
    if (isSoftDeleted(row)) continue;
    if (row.active_flag !== true) continue;
    if (!ADMIN_ROLES.includes(row.role)) continue;
    const org = row.organization_id ?? '';
    adminCountByOrg.set(org, (adminCountByOrg.get(org) ?? 0) + 1);
  }

  const lastAdmins = new Set();
  for (const row of rows) {
    if (isSoftDeleted(row)) continue;
    if (row.active_flag !== true) continue;
    if (!ADMIN_ROLES.includes(row.role)) continue;
    const org = row.organization_id ?? '';
    if (adminCountByOrg.get(org) === 1) lastAdmins.add(row.account_id);
  }
  return lastAdmins;
}

/**
 * Classifies every account row.
 *
 * @param rows Account rows, as ACCOUNTS_READ_SQL returns them: account_id,
 *   login_email, role, organization_id, is_platform_owner, athlete_id,
 *   athlete_record_live, active_flag, deleted_at. Extra fields are carried
 *   through to the report untouched.
 * @param options.alsoRetire Login emails or account ids the owner has
 *   confirmed. Moves an account off the hold list.
 * @param options.allowOrphanOrganizationIds Organizations the owner accepts
 *   leaving without an administrator. Required on top of `alsoRetire` to
 *   retire a last admin.
 * @param options.parentCascade D16-WIDEN: `{ checkedAccountIds, rows,
 *   elsewhereAccountIds }`, the ids testParentCandidateIds gave and what
 *   PARENT_CASCADE_READ_SQL and PARENT_ELSEWHERE_READ_SQL returned for them.
 *   Without it every test parent is held as unknown.
 * @returns Per-account decisions plus the refusals the runner must honour.
 */
export function planAccountCleanup(rows, options = {}) {
  const alsoRetire = Array.isArray(options.alsoRetire) ? options.alsoRetire : [];
  const allowOrphan = (Array.isArray(options.allowOrphanOrganizationIds)
    ? options.allowOrphanOrganizationIds
    : []).map(normalize);

  const collisions = findCaseCollisions(rows);
  const lastAdmins = findLastAdmins(rows);
  const testParents = testParentCandidateIds(rows);
  const testParentIds = new Set(testParents);
  const verdicts = cascadeVerdicts(testParents, options.parentCascade);

  const decisions = rows.map((row) => {
    const named = matchesIdentity(row, alsoRetire);
    const collision = collisions.has(row.account_id);
    const decide = (disposition, reason, extra = {}) => ({ ...row, disposition, reason, named, collision, ...extra });

    // Order is load-bearing: every rule that can refuse a retirement is
    // evaluated before the rule that grants one.

    // 1. Already soft-deleted. Hard deletion belongs to the retention job.
    if (isSoftDeleted(row)) return decide('skip', 'ALREADY_SOFT_DELETED');

    // 1a. Staging-gate fixtures. Ahead of every rule that can grant a
    //     retirement, including a name in `alsoRetire` -- naming one is refused
    //     below rather than honoured.
    if (isGateFixture(row)) return decide('skip', 'GATE_FIXTURE');

    // 1b. A login with a live athlete record behind it, whatever its role and
    //     whether or not it is active. The case this exists for is a child who
    //     was added to the roster and never redeemed an activation code: the
    //     login is inactive, on no list, and rule 10 would retire it -- after
    //     which the athlete record is still held by a deleted login and intake
    //     cannot issue the child another. Not overridable by name; an admin
    //     who wants such a login off deactivates it in the app.
    if (row.athlete_record_live === true) return decide('skip', 'LIVE_ATHLETE_RECORD');

    // 1c. The caller did not say, as a boolean, whether a live athlete record
    //     stands behind this login (ACCOUNTS_READ_SQL always does): the row is
    //     linked to an athlete and carries no answer, or carries one that is
    //     neither true nor false. Not knowing is not the same as "not live",
    //     so this waits rather than falling through to a rule that could
    //     retire it. A row with no link and no answer has nothing to ask about.
    if (row.athlete_record_live !== false) {
      const unanswered = row.athlete_record_live === undefined || row.athlete_record_live === null;
      if (hasAthleteLink(row) || !unanswered) return decide('hold', 'ATHLETE_RECORD_STATE_UNKNOWN');
    }

    // 2. Platform ownership, independent of the keep list. If the list is ever
    //    edited badly, this is what stops the run taking the last way in.
    if (row.is_platform_owner === true) return decide('keep', 'PLATFORM_OWNER');

    // 3. The owner's keep list.
    //
    //    A collision pair whose shared address is on the keep list -- which is
    //    the live Danielle@/danielle@ case -- lands here, so BOTH rows are kept
    //    and neither is touched. That is the safe outcome, and it is not the
    //    same as the collision being resolved: `collision` stays set on both
    //    rows and the runner reports them, because deciding which row is the
    //    real account is a rename or a merge, not a retirement.
    if (matchesIdentity(row, KEEP_LOGIN_EMAILS)) return decide('keep', 'KEEP_LIST');

    // 4. Parents. Setting accounts.deleted_at on a parent fires
    //    pilot.cascade_parent_deletion, which soft-deletes every athlete linked
    //    through guardian_links -- minors' records, from a cleanup aimed at test
    //    residue. Not overridable here; pilot-cleanup-deleted-data.mjs is the
    //    path that may remove a parent.
    //
    //    One exception (D16-WIDEN, App Overwatch's Q1 A on #2399): a
    //    switched-off test parent (TEST_ID_PATTERNS.parent) whose cascade
    //    reaches only test records -- every athlete in ppbf-default-org (whose
    //    athletes and parents Jason called placeholders, OD-2026-09-28-011
    //    item 8), held only by test parents that retire with it, with no login
    //    of its own switched on, carrying an email or a gate fixture -- and no
    //    guardian record of the parent's in another gym. Any other case holds and
    //    the cascade never runs. Only RETIRE_TEST_PARENTS_SQL can retire one,
    //    and it asks all of this again when it writes. A name lifts nothing.
    if (row.role === 'parent') {
      if (!testParentIds.has(row.account_id)) return decide('hold', 'PARENT_ROLE_CASCADES_TO_ATHLETES');
      const verdict = verdicts.get(row.account_id);
      if (verdict === undefined) return decide('hold', 'TEST_PARENT_CASCADE_UNKNOWN');
      const cascade = {
        cascade_athlete_ids: [...verdict.athleteIds].sort(),
        cascade_athlete_login_ids: [...verdict.loginIds].sort(),
        cascade_failed_checks: [...verdict.failed].sort(),
      };
      if (verdict.failed.size > 0) return decide('hold', 'TEST_PARENT_REACHES_NON_TEST_ATHLETE', cascade);
      return decide('retire', 'TEST_ID_SWITCHED_OFF', cascade);
    }

    // 5. Last administrator of an organization.
    if (lastAdmins.has(row.account_id)) {
      const orgAllowed = allowOrphan.includes(normalize(row.organization_id));
      if (!(named && orgAllowed)) return decide('hold', 'LAST_ACTIVE_ADMIN_OF_ORGANIZATION');
      return decide('retire', 'NAMED_FOR_RETIREMENT');
    }

    // 6. Case-collision pairs, which an email cannot disambiguate.
    if (collision) {
      const namedByAccountId = matchesIdentity(row, alsoRetire.filter(
        (identity) => normalize(identity) === normalize(row.account_id),
      ));
      if (!namedByAccountId) return decide('hold', 'LOGIN_EMAIL_CASE_COLLISION');
      return decide('retire', 'NAMED_FOR_RETIREMENT');
    }

    // 7. Confirmed by the owner.
    if (named) return decide('retire', 'NAMED_FOR_RETIREMENT');

    // 8. Named in the handoff as unresolved.
    if (matchesIdentity(row, HOLD_IDENTITIES)) return decide('hold', 'HOLD_LIST_NEEDS_CONFIRMATION');

    // 9. Still active and not accounted for above. Active means someone may be
    //    using it, so it waits for a decision rather than assuming one.
    if (row.active_flag === true) return decide('hold', 'ACTIVE_NOT_ON_KEEP_LIST');

    // 9a. A switched-off test login of a staff role (D16-WIDEN): no email, no
    //     athlete link, in ppbf-default-org, its id a test id of its role
    //     (TEST_ID_PATTERNS). Rule 10 would hold it, because that gym counts
    //     as live. Parents never get here (rule 4).
    if (isSwitchedOffTestLogin(row)) return decide('retire', 'TEST_ID_SWITCHED_OFF');

    // 10. Inactive, not a parent, not on any list, in a gym that is not live:
    //     the gate-run residue this cleanup exists for. In a live gym an
    //     inactive login may be a real coach, staff member or volunteer a gym
    //     admin switched off, which is reversible (OD-2026-10-07-009,
    //     OD-2026-11-19-025) and D16 keeps real people, so it is held for the
    //     owner to see (CL-D16, App Overwatch's review of #2335).
    if (isLiveGym(row)) return decide('hold', 'INACTIVE_IN_LIVE_GYM');
    return decide('retire', 'INACTIVE_RESIDUE');
  });

  // Every named identity must resolve to exactly one row. A typo that silently
  // matched nothing would read as "confirmed and cleaned up" in the output
  // while leaving the account in place.
  const unmatchedNames = alsoRetire.filter((identity) => normalize(identity) !== '' && !rows.some(
    (row) => matchesIdentity(row, [identity]),
  ));

  // A named identity that lands on keep is a contradiction, not a precedence
  // question. Refuse rather than pick a winner. A named gate fixture is the
  // same contradiction: the operator asked for a retirement the plan will not
  // make, and a skip would otherwise pass silently. So is a named login with
  // a live athlete record behind it.
  const refusedNames = decisions
    .filter((decision) => decision.named && (
      decision.disposition === 'keep'
      || decision.reason === 'GATE_FIXTURE'
      || decision.reason === 'LIVE_ATHLETE_RECORD'
    ))
    .map((decision) => ({ account_id: decision.account_id, reason: decision.reason }));

  const blockedNames = decisions
    .filter((decision) => decision.named && decision.disposition === 'hold')
    .map((decision) => ({ account_id: decision.account_id, reason: decision.reason }));

  // Every athlete a retiring test parent's cascade can reach, once each: the
  // reviewed set ($2) for RETIRE_TEST_PARENTS_SQL.
  const cascadeAthleteIds = [...new Set(decisions
    .filter((decision) => decision.disposition === 'retire' && Array.isArray(decision.cascade_athlete_ids))
    .flatMap((decision) => decision.cascade_athlete_ids))].sort();
  // Their logins the trigger closes with them (each also listed as skipped
  // under rule 1b, because no retire statement touches it).
  const cascadeAthleteLoginIds = [...new Set(decisions
    .filter((decision) => decision.disposition === 'retire' && Array.isArray(decision.cascade_athlete_login_ids))
    .flatMap((decision) => decision.cascade_athlete_login_ids))].sort();

  return {
    decisions,
    cascadeAthleteIds,
    cascadeAthleteLoginIds,
    keep: decisions.filter((decision) => decision.disposition === 'keep'),
    hold: decisions.filter((decision) => decision.disposition === 'hold'),
    retire: decisions.filter((decision) => decision.disposition === 'retire'),
    skip: decisions.filter((decision) => decision.disposition === 'skip'),
    alreadySoftDeleted: decisions.filter((decision) => decision.reason === 'ALREADY_SOFT_DELETED'),
    gateFixtures: decisions.filter((decision) => decision.reason === 'GATE_FIXTURE'),
    liveAthleteLogins: decisions.filter((decision) => decision.reason === 'LIVE_ATHLETE_RECORD'),
    collisions: decisions.filter((decision) => decision.collision),
    unmatchedNames,
    refusedNames,
    blockedNames,
  };
}

/**
 * Reason counts for the audit row, over the accounts the retire statement
 * actually retired -- not over the plan.
 *
 * The runner's UPDATE carries its own guards (not a parent, not already
 * deleted, not a gate fixture), so it can return fewer rows than the plan
 * listed. Counting reasons from the plan would then leave a durable audit
 * record whose reasons add up to more than its retired_count.
 *
 * @param retireDecisions The plan's `retire` list.
 * @param retiredIds Account ids the UPDATE returned.
 */
export function countRetiredReasons(retireDecisions, retiredIds) {
  const retired = new Set(retiredIds);
  const totals = {};
  for (const decision of retireDecisions) {
    if (!retired.has(decision.account_id)) continue;
    totals[decision.reason] = (totals[decision.reason] ?? 0) + 1;
  }
  return totals;
}

/**
 * Masks the local part of a minor's or guardian's login email.
 *
 * The report exists to be read, and the accounts being confirmed are staff, so
 * their addresses print in full. Athlete and parent rows are in the same table
 * and would otherwise print a child's address into a terminal log for no
 * benefit -- nothing about confirming residue needs to read them.
 *
 * `athleteLinked` masks on the athlete link as well as the role: a login with
 * an athlete record behind it can carry another role (volunteer, staff), and
 * the role alone would print that address in full.
 */
export function maskEmailForRole(loginEmail, role, athleteLinked = false) {
  if (typeof loginEmail !== 'string' || loginEmail === '') return null;
  if (role !== 'athlete' && role !== 'parent' && athleteLinked !== true) return loginEmail;

  const at = loginEmail.indexOf('@');
  if (at <= 0) return '***';
  const local = loginEmail.slice(0, at);
  const domain = loginEmail.slice(at);
  return `${local.slice(0, 1)}***${domain}`;
}

// ---------------------------------------------------------------------------
// Workflow path (CL-D16, OD-2026-10-08-009 D16): a public Actions log may carry
// counts and a fingerprint, never an email or an account id. The full list goes
// to a private blob; see .github/workflows/cleanup-test-logins.yml.
// ---------------------------------------------------------------------------

/** The phrase apply mode must be given, exactly. */
export const APPLY_CONFIRM_PHRASE = 'RETIRE TEST LOGINS';

/**
 * Fingerprint of the set a run would retire: sha256 over the sorted account_id,
 * athlete_id, lowercased login email, role and organization_id of every
 * `retire` decision, plus one line per athlete a retiring test parent's cascade
 * can reach (D16-WIDEN). Report mode prints it;
 * apply mode refuses unless a fresh plan gives the same value, so apply can
 * only act on the list that was reviewed, children included. A plan that
 * retires no parent hashes as it did before D16-WIDEN.
 */
export function planFingerprint(retire) {
  const lines = retire
    .map((decision) => [
      decision.account_id,
      decision.athlete_id ?? '',
      normalize(decision.login_email),
      decision.role ?? '',
      decision.organization_id ?? '',
    ].join('\t'))
    // JSON, so no id can forge another line; none for a plan with no parent.
    .concat(retire.flatMap((decision) => [
      ...(Array.isArray(decision.cascade_athlete_ids) ? decision.cascade_athlete_ids : [])
        .map((athleteId) => JSON.stringify(['cascade', decision.account_id, athleteId])),
      ...(Array.isArray(decision.cascade_athlete_login_ids) ? decision.cascade_athlete_login_ids : [])
        .map((loginId) => JSON.stringify(['cascade-login', decision.account_id, loginId])),
    ]))
    .sort();
  return `sha256:${createHash('sha256').update(lines.join('\n')).digest('hex')}`;
}

/**
 * The apply gate: null when apply may go on, else a reason code. Checked
 * before the first write, in the order a person would fix them.
 */
export function checkApplyGate({ confirm, expectedFingerprint, fingerprint }) {
  if (confirm !== APPLY_CONFIRM_PHRASE) return 'CONFIRM_PHRASE_MISSING';
  if (typeof expectedFingerprint !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(expectedFingerprint)) {
    return 'EXPECTED_FINGERPRINT_MISSING';
  }
  if (expectedFingerprint !== fingerprint) return 'FINGERPRINT_MISMATCH';
  return null;
}

/** Counts per disposition and reason: safe for a public log. */
export function reasonCountsByDisposition(decisions) {
  const totals = {};
  for (const decision of decisions) {
    const key = `${decision.disposition}:${decision.reason}`;
    totals[key] = (totals[key] ?? 0) + 1;
  }
  return totals;
}
