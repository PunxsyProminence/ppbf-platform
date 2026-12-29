import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

// READ-ONLY. Counts the guardians' logins that already touch more than one gym,
// so the owner knows before #3162 ships whether any real family is one of them.
// #3162 changes what a gym's delete does to a login another gym still uses
// (OD-2026-12-28-002; src/server/pilot/loginLeavesGym.ts).
//
// WHOSE LOGIN COUNTS. One that is not deleted and is a guardian: a
// pilot.parents row names it, or it holds an active membership with role
// 'parent'. Its home gym is pilot.accounts.organization_id.
//
//   a. an active membership, in any role, in a gym other than home
//   b. a switched-off membership with a role other than 'parent' in a gym other
//      than home
//   c. a guardian record (pilot.parents) in a gym other than home
//   d. any of a, b or c
//   e. a guardian in one gym, and used by a gym other than that one. "Used" is
//      otherGymUsingLogin's rule in loginLeavesGym.ts: an active membership, a
//      membership other than 'parent' that is switched off, or a guardian
//      record. If that rule changes, change `uses` below with it; the test
//      compares the two.
//
// d can be more than e: a login whose home gym holds nothing for it, or only an
// ended parent membership, is in d and is used by one gym only.
//
// THERE IS NO APPLY PATH IN THIS FILE. The one SELECT runs inside a read-only
// transaction that is rolled back, so PostgreSQL itself refuses a write.
//
// It is a report, not a gate. Exit codes: 0 it counted, whatever the counts; 1
// it could not count. Counts only: no ids, names, emails or gyms are printed.

function required(name) {
  const value = process.env[name];
  if (!value?.trim()) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value.trim();
}

// Same reasoning as db.ts's resolveSslConfig and the migration runners:
// production/staging always require TLS.
function resolveSslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') {
    return false;
  }
  return { rejectUnauthorized: true };
}

const COUNT_SQL = `
  with guardian_in as (
    select account_id, organization_id from pilot.parents where account_id is not null
    union
    select account_id, organization_id from pilot.organization_memberships
     where role = 'parent' and active_flag
  ),
  uses as (
    select account_id, organization_id from pilot.organization_memberships
     where active_flag or role <> 'parent'
    union
    select account_id, organization_id from pilot.parents where account_id is not null
  ),
  logins as (
    select
      exists (select 1 from pilot.organization_memberships m
               where m.account_id = acc.account_id and m.organization_id <> acc.organization_id
                 and m.active_flag) as a,
      exists (select 1 from pilot.organization_memberships m
               where m.account_id = acc.account_id and m.organization_id <> acc.organization_id
                 and not m.active_flag and m.role <> 'parent') as b,
      exists (select 1 from pilot.parents p
               where p.account_id = acc.account_id and p.organization_id <> acc.organization_id) as c,
      exists (select 1 from guardian_in g
                join uses u on u.account_id = g.account_id and u.organization_id <> g.organization_id
               where g.account_id = acc.account_id) as e
      from pilot.accounts acc
     where acc.deleted_at is null
       and exists (select 1 from guardian_in g where g.account_id = acc.account_id)
  )
  select
    (count(*) filter (where a))::int as a,
    (count(*) filter (where b))::int as b,
    (count(*) filter (where c))::int as c,
    (count(*) filter (where a or b or c))::int as d,
    (count(*) filter (where e))::int as e
  from logins`;

export async function countTwoGymGuardians(client) {
  await client.query('BEGIN TRANSACTION READ ONLY');
  try {
    const { a, b, c, d, e } = (await client.query(COUNT_SQL)).rows[0];
    return { a, b, c, d, e };
  } finally {
    await client.query('ROLLBACK').catch(() => {});
  }
}

export async function run() {
  const connectionString = required('AZURE_POSTGRES_CONNECTION_STRING');
  const client = new Client({ connectionString, ssl: resolveSslConfig() });
  await client.connect();
  let counts;
  try {
    counts = await countTwoGymGuardians(client);
  } finally {
    await client.end();
  }

  console.log("PILOT TWO-GYM GUARDIANS CHECK: guardians' logins, deleted ones left out (read-only; nothing changed)");
  console.log(`a. active membership in a gym other than their home gym: ${counts.a}`);
  console.log(`b. switched-off staff membership in a gym other than their home gym: ${counts.b}`);
  console.log(`c. guardian record in a gym other than their home gym: ${counts.c}`);
  console.log(`d. any of a, b or c, each login once: ${counts.d}`);
  console.log(`e. guardian in one gym and used by another gym, each login once: ${counts.e}`);
  console.log('Anything above 0 goes to the owner before #3162 ships.');
  return 0;
}

const isMainModule = process.argv[1] === fileURLToPath(import.meta.url);
if (isMainModule) {
  try {
    process.exitCode = await run();
  } catch (error) {
    console.error('PILOT TWO-GYM GUARDIANS CHECK FAIL: could not count (read-only; nothing changed)');
    console.error(String(error));
    process.exit(1);
  }
}
