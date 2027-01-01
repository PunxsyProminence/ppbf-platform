// Staff whose home gym is another one. pilot.accounts holds one home gym, one
// home role and an athlete_id of the home gym only; what a login may do in a
// gym is its active membership there. The people named `*-both` in the two-gym
// database (src/testing/twoGyms.ts) are home in gym A and active in gym B, so
// each reader here is asked from gym B.
//
// Each is also asked about someone with no active membership in gym B: one who
// left, and one who was never a member.
//
// Test data only. It NEVER connects to production or staging.

import { createECDH, randomBytes, randomUUID } from 'node:crypto';

import type { Client } from 'pg';

import { GET as exportRoster } from '@/app/api/pilot/admin/export/roster/route';
import { ATHLETE, GYM_A, GYM_B, call, startTwoGyms, stopTwoGyms, type DropRule } from '@/src/testing/twoGyms';

import { assertActiveCoachAccount } from './access';
import { listPersonClearancesForVerification, listStaffCredentialStatus } from './clearanceRegister';
import { deliverEmailAlertSend, type EmailAlertSenderDependencies } from './emailAlertSender';
import { listOrganizationFeedback } from './feedback';
import { countEligibleVoters, getTally, resolveActorDisplayName } from './onePercentClub';
import { getSubjectIdentity } from './profileDb';
import { deliverPushAlertSend, type PushAlertSenderDependencies } from './pushAlertSender';
import { planRosterImport } from './rosterImport';
import { listCoachDisplayNames } from './schedulerDb';

jest.setTimeout(600_000);

const dropRule: DropRule = (client, table, rule) => client.query(
  `alter table pilot.${table} drop constraint if exists "${rule}" cascade; drop index if exists pilot."${rule}"`,
);

const COACH = 'coach-both';
const LOGIN = 'dana.reyes@example.org';
/** Home in gym A and never a member of gym B. */
const STRANGER = 'coach-only-a';

let db: Client;
beforeAll(async () => {
  db = await startTwoGyms(dropRule);
  await db.query('set session_replication_role = replica');
  await db.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider, login_email, active_flag)
     values ($1, 'coach', $2, 'microsoft', 'only.a@example.org', true)`, [STRANGER, GYM_A],
  );
  await db.query(
    `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'coach', true)`, [STRANGER, GYM_A],
  );
  // Frees the home gym's athlete record, so a test can link it to the coach.
  await db.query(`update pilot.accounts set athlete_id = null where account_id = 'athlete-a'`);
});
afterAll(stopTwoGyms);
beforeEach(async () => {
  await db.query(`update pilot.accounts set active_flag = true, deleted_at = null, athlete_id = null, login_email = $2 where account_id = $1`, [COACH, LOGIN]);
  await db.query(`update pilot.organization_memberships set active_flag = true, role = 'coach' where account_id = $1`, [COACH]);
});

const leavesGymB = () => db.query(
  'update pilot.organization_memberships set active_flag = false where account_id = $1 and organization_id = $2', [COACH, GYM_B],
);
const roleInGymB = (role: string) => db.query(
  'update pilot.organization_memberships set role = $3 where account_id = $1 and organization_id = $2', [COACH, GYM_B, role],
);

/** The three people every reader is asked about. */
const PEOPLE: Array<[string, string, () => Promise<unknown>, boolean]> = [
  ['a coach whose home is the other gym', COACH, async () => undefined, true],
  ['a coach who left this gym', COACH, leavesGymB, false],
  ['a coach who was never a member here', STRANGER, async () => undefined, false],
];

describe('1. a safety alert of this gym', () => {
  const b64url = (bytes: Buffer) => bytes.toString('base64url');
  const key = () => { const pair = createECDH('prime256v1'); pair.generateKeys(); return b64url(pair.getPublicKey()); };
  const claimed = (table: string, accountId: string) => db.query(
    `insert into pilot.${table} (organization_id, account_id, user_type, event_kind, event_id, status, tries, lease_token, lease_expires_at)
     values ($1, $2, 'staff', 'safety_escalation', $3, 'sending', 1, $4, clock_timestamp() + interval '10 minutes')
     returning send_id, organization_id, account_id, user_type, event_kind, event_id, tries, lease_token`,
    [GYM_B, accountId, randomUUID(), randomUUID()],
  ).then(({ rows }) => rows[0]);

  /** What each sender does with one claimed row, and where it sent to. */
  async function alerts(accountId: string) {
    const sentTo: string[] = [];
    const email: EmailAlertSenderDependencies = {
      prepareSend: async () => async (message) => { sentTo.push(message.to); },
      gymName: async () => 'Gym', now: () => new Date(), clockMs: () => Date.now(), stillReads: async () => true,
    };
    const push: PushAlertSenderDependencies = {
      env: {}, post: async (details) => { sentTo.push(details.endpoint); return 201; },
      now: () => new Date(), clockMs: () => Date.now(), stillReads: async () => true,
    };
    const pair = createECDH('prime256v1');
    pair.generateKeys();
    const vapid = { subject: 'mailto:push@example.test', publicKey: b64url(pair.getPublicKey()), privateKey: b64url(Buffer.from(pair.getPrivateKey('hex').padStart(64, '0'), 'hex')) };
    const emailed = await claimed('email_alert_sends', accountId);
    const pushed = await claimed('push_alert_sends', accountId);
    const outcome = { email: await deliverEmailAlertSend(emailed, email), push: await deliverPushAlertSend(pushed, vapid, push) };
    const reasons = (await db.query(
      `select skip_reason from pilot.email_alert_sends where send_id = $1 union all select skip_reason from pilot.push_alert_sends where send_id = $2`,
      [emailed.send_id, pushed.send_id],
    )).rows.map((row) => row.skip_reason);
    return { ...outcome, reasons, sentTo };
  }

  beforeEach(async () => {
    await db.query('delete from pilot.email_alert_switches');
    await db.query('delete from pilot.push_subscriptions');
    await db.query('delete from pilot.organization_email_alert_events');
    for (const accountId of [COACH, STRANGER]) {
      await db.query(
        `insert into pilot.email_alert_switches (organization_id, account_id, user_type, switched_on, switched_on_at) values ($1, $2, 'staff', true, now())`,
        [GYM_B, accountId],
      );
      await db.query(
        `insert into pilot.push_subscriptions (organization_id, account_id, user_type, endpoint, key_p256dh, key_auth) values ($1, $2, 'staff', $3, $4, $5)`,
        [GYM_B, accountId, `https://push.example.test/${accountId}`, key(), b64url(randomBytes(16))],
      );
    }
  });

  const SENT = { email: 'sent', push: 'sent', sentTo: [LOGIN, `https://push.example.test/${COACH}`] };
  const refused = (reason: string) => ({ email: 'skipped', push: 'skipped', reasons: [reason, reason], sentTo: [] });

  test('reaches a coach whose home is the other gym', async () => {
    expect(await alerts(COACH)).toMatchObject(SENT);
  });

  test.each([
    ['who left this gym', leavesGymB, 'sign_in_off'],
    ['whose login is switched off', () => db.query('update pilot.accounts set active_flag = false where account_id = $1', [COACH]), 'sign_in_off'],
    ['whose login is deleted', () => db.query('update pilot.accounts set deleted_at = now() where account_id = $1', [COACH]), 'sign_in_off'],
    ['who is a volunteer here, a coach at home', () => roleInGymB('volunteer'), 'not_offered'],
  ])('does not reach one %s', async (_label, change, reason) => {
    await change();
    expect(await alerts(COACH)).toEqual(refused(reason));
  });

  test('reaches the admin here who coaches at home: a Microsoft sign-in opens this gym to them', async () => {
    await roleInGymB('organization_admin');
    expect(await alerts(COACH)).toMatchObject(SENT);
    // At home the home role decides, and there no sign-in would open it.
    await db.query('update pilot.accounts set organization_id = $2 where account_id = $1', [COACH, GYM_B]);
    try {
      expect(await alerts(COACH)).toEqual(refused('sign_in_off'));
    } finally {
      await db.query('update pilot.accounts set organization_id = $2 where account_id = $1', [COACH, GYM_A]);
    }
  });

  test('does not reach a coach who was never a member here', async () => {
    expect(await alerts(STRANGER)).toEqual(refused('sign_in_off'));
  });

  // Gym B has a child under the same athlete_id: the age read is the home record's.
  test.each([
    ['an adult at home', '1990-01-01', '2012-01-01', SENT],
    ['a child at home', '2012-01-01', '1990-01-01', refused('not_offered')],
  ])('a linked athlete record is read in the home gym: %s', async (_label, home, here, expected) => {
    const dobs = (await db.query('select organization_id, dob::text from pilot.athletes where athlete_id = $1', [ATHLETE])).rows;
    const setDob = (gym: string, dob: string) => db.query('update pilot.athletes set dob = $3 where organization_id = $1 and athlete_id = $2', [gym, ATHLETE, dob]);
    await setDob(GYM_A, home);
    await setDob(GYM_B, here);
    await db.query('update pilot.accounts set athlete_id = $2 where account_id = $1', [COACH, ATHLETE]);
    try {
      expect(await alerts(COACH)).toMatchObject(expected);
    } finally {
      for (const row of dobs) await setDob(row.organization_id, row.dob);
    }
  });
});

describe('2. credentials', () => {
  const queued = async (accountId: string) => (await listPersonClearancesForVerification(GYM_B)).filter((row) => row.person_account_id === accountId);
  const shown = async (accountId: string) => (await listStaffCredentialStatus(GYM_B)).filter((row) => row.account_id === accountId);
  beforeEach(async () => {
    await db.query('delete from pilot.person_clearances where person_account_id = any($1::text[])', [[COACH, STRANGER]]);
    for (const accountId of [COACH, STRANGER]) {
      await db.query(
        `insert into pilot.person_clearances (organization_id, clearance_id, person_account_id, clearance_type_id, status)
         select organization_id, 'clr-' || $2, $2, clearance_type_id, 'submitted' from pilot.clearance_types
          where organization_id = $1 and active order by clearance_type_id limit 1`, [GYM_B, accountId],
      );
    }
  });

  test.each(PEOPLE)('%s', async (_label, accountId, change, here) => {
    await change();
    // The queue keeps the document of someone this gym switched off (below); the list of who works here does not.
    const ofThisGym = here || (await db.query('select 1 from pilot.organization_memberships where account_id = $1 and organization_id = $2', [accountId, GYM_B])).rows.length > 0;
    expect(await queued(accountId)).toHaveLength(ofThisGym ? 1 : 0);
    expect((await shown(accountId)).filter((row) => row.status === 'submitted')).toHaveLength(here ? 1 : 0);
  });

  test.each([['home', GYM_B], ['another gym', GYM_A]])('a document still waiting stays in the queue when its owner is switched off here, their home %s', async (_label, home) => {
    await db.query('update pilot.accounts set organization_id = $2 where account_id = $1', [COACH, home]);
    await db.query('update pilot.organization_memberships set active_flag = false where account_id = $1 and organization_id = $2', [COACH, GYM_B]);
    expect(await queued(COACH)).toEqual([expect.objectContaining({ status: 'submitted', person_role: 'coach' })]);
    // With no membership row at all, only their home gym has them, as before.
    await db.query('delete from pilot.organization_memberships where account_id = $1 and organization_id = $2', [COACH, GYM_B]);
    const left = (await queued(COACH)).length;
    await db.query(`insert into pilot.organization_memberships (account_id, organization_id, role) values ($1, $2, 'coach')`, [COACH, GYM_B]);
    await db.query('update pilot.accounts set organization_id = $2 where account_id = $1', [COACH, GYM_A]);
    expect(left).toBe(home === GYM_B ? 1 : 0);
  });

  test('the role is the one held in this gym', async () => {
    await roleInGymB('volunteer');
    expect((await queued(COACH))[0].person_role).toBe('volunteer');
    expect(new Set((await shown(COACH)).map((row) => row.role))).toEqual(new Set(['volunteer']));
    await roleInGymB('parent');
    expect(await shown(COACH)).toEqual([]);
  });
});

describe('3. assigning a coach', () => {
  const taken = async (accountId: string) => ({
    assigned: await assertActiveCoachAccount(GYM_B, accountId, 'coach_id').then(() => true, () => false),
    imported: (await planRosterImport(GYM_B, [{
      athlete_id: 'ath-new', full_name: 'New Athlete', date_of_birth: '2012-01-01', weight_class: '100', gym_status: 'active',
      emergency_contact_note: 'contact', coach_account_id: accountId, member_type: '', address_line1: '', city: '', state: '', postal_code: '',
    }])).rows[0].outcome === 'create',
  });

  test.each([
    ...PEOPLE,
    ['a volunteer here, a coach at home', COACH, () => roleInGymB('volunteer'), false],
    ['a login switched off', COACH, () => db.query('update pilot.accounts set active_flag = false where account_id = $1', [COACH]), false],
  ] as typeof PEOPLE)('%s', async (_label, accountId, change, here) => {
    await change();
    expect(await taken(accountId)).toEqual({ assigned: here, imported: here });
  });
});

describe('4. names', () => {
  beforeEach(async () => {
    // No typed name: the name comes from the login.
    await db.query('update pilot.account_profiles set staff_display_name = null where account_id = $1', [COACH]);
    await db.query(`delete from pilot.feedback_submissions where submitted_by_account_id = any($1::text[])`, [[COACH, STRANGER]]);
    for (const accountId of [COACH, STRANGER]) {
      await db.query(
        `insert into pilot.feedback_submissions (organization_id, submitted_by_account_id, submitted_by_role, kind, body, route, triage_status)
         values ($1, $2, 'coach', 'idea', 'by ' || $2::text, 'product', 'new')`, [GYM_B, accountId],
      );
    }
  });

  const login = (accountId: string) => (accountId === COACH ? LOGIN : 'only.a@example.org');
  const spoken = (accountId: string) => (accountId === COACH ? 'Dana Reyes' : 'Only A');

  test.each(PEOPLE)('%s', async (_label, accountId, change, here) => {
    await change();
    await db.query('update pilot.athletes set coach_id = $3 where organization_id = $1 and athlete_id = $2', [GYM_B, ATHLETE, accountId]);
    const roster = await call(exportRoster, { id: '', path: '/api/pilot/admin/export/roster', file: '' }, 'organization_admin', GYM_B);
    await db.query('update pilot.athletes set coach_id = $3 where organization_id = $1 and athlete_id = $2', [GYM_B, ATHLETE, COACH]);
    expect(roster).toMatch(/^200 /);
    expect(roster).toContain(accountId);
    // One comparison, so a failure shows every reader that is wrong.
    expect({
      schedule: (await listCoachDisplayNames(GYM_B, [accountId])).get(accountId),
      card: (await getSubjectIdentity(GYM_B, accountId))?.fullName ?? null,
      feedback: (await listOrganizationFeedback(GYM_B)).find((row) => row.body === `by ${accountId}`)?.submitter_name,
      roster: roster.includes(login(accountId)),
    }).toEqual({
      schedule: here ? `Coach ${spoken(accountId)}` : 'Your coach',
      card: here ? spoken(accountId) : null,
      feedback: here ? login(accountId) : null,
      roster: here,
    });
  });

  test('an administrator is named by the name this gym typed', async () => {
    await roleInGymB('organization_admin');
    await db.query(`update pilot.account_profiles set staff_display_name = 'Dana R' where account_id = $1 and organization_id = $2`, [COACH, GYM_B]);
    const { rowCount } = await db.query(`select 1 from pilot.account_profiles where account_id = $1 and organization_id = $2`, [COACH, GYM_B]);
    expect(rowCount).toBeGreaterThan(0);
    const named = () => resolveActorDisplayName({ organizationId: GYM_B, accountId: COACH, role: 'organization_admin' });
    expect(await named()).toBe('Admin Dana R');
    await leavesGymB();
    expect(await named()).toBe('An administrator');
  });

  test('votes and voters are the active staff of this gym', async () => {
    const nomination = (await db.query('select nomination_id from pilot.one_percent_nominations where organization_id = $1 order by 1 limit 1', [GYM_B])).rows[0].nomination_id;
    await db.query('delete from pilot.one_percent_votes where organization_id = $1 and nomination_id = $2', [GYM_B, nomination]);
    for (const accountId of [COACH, STRANGER]) {
      await db.query(
        `insert into pilot.one_percent_votes (organization_id, nomination_id, voter_account_id, voter_role, vote) values ($1, $2, $3, 'coach', 'yes')`,
        [GYM_B, nomination, accountId],
      );
    }
    // admin-b and the visiting coach; never the coach of the other gym only.
    expect(await countEligibleVoters(GYM_B)).toBe(2);
    expect(await getTally(GYM_B, nomination)).toMatchObject({ yes_count: 1, eligible_count: 2 });
    await leavesGymB();
    expect(await countEligibleVoters(GYM_B)).toBe(1);
    expect(await getTally(GYM_B, nomination)).toMatchObject({ yes_count: 0, eligible_count: 1 });
  });

  test('a home athlete_id never names the child this gym has under the same id', async () => {
    await db.query('update pilot.accounts set athlete_id = $2 where account_id = $1', [COACH, ATHLETE]);
    expect(await getSubjectIdentity(GYM_B, COACH)).toMatchObject({ fullName: 'Dana Reyes', athleteId: null });
    expect((await getSubjectIdentity(GYM_A, COACH))?.athleteId).toBe(ATHLETE);
    expect((await listOrganizationFeedback(GYM_B)).find((row) => row.body === `by ${COACH}`)?.submitter_name).toBe(LOGIN);
  });
});
