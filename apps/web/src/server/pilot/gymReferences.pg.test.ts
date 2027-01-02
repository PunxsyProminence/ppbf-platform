// The checks that keep one gym's record from naming another's (gymReferences.ts),
// on the two-gym database the isolation suites use (src/testing/twoGyms.ts).
// gymWriteIsolation.pg.test.ts proves the routes call them. This proves what they
// accept and refuse, and the two things that suite does not reach: another child
// of the SAME gym, and a change of coach on the athlete update route.
//
// Test data only. It NEVER connects to production or staging.

import { randomUUID } from 'node:crypto';

import type { Client } from 'pg';

import {
  ATHLETE, GYM_A, GYM_B, ONLY_GYM_B, call, gymDay, keyValue, startTwoGyms, stopTwoGyms, type DropRule, type Handler,
} from '@/src/testing/twoGyms';

import { activityOfGym, assertCoachOfGym, assertRecordsOfGym, incidentOfGym, standardOfGym } from './gymReferences';

jest.setTimeout(300_000);

const dropRule: DropRule = (client, table, rule) => client.query(
  `alter table pilot.${table} drop constraint if exists "${rule}" cascade; drop index if exists pilot."${rule}"`,
);

let db: Client;
beforeAll(async () => { db = await startTwoGyms(dropRule); });
afterAll(stopTwoGyms);

const refused = { status: 400 };

describe.each([
  ['an activity', 'activity_id', 'text'],
  ['an assessment', 'assessment_id', 'uuid'],
  ['an assessment protocol', 'protocol_id', 'text'],
  ['a behavior standard', 'standard_id', 'text'],
] as const)('naming %s', (what, column, type) => {
  const own = () => [0, 2].map((extra) => keyValue(column, type, GYM_A, extra));
  const theirs = () => (what === 'an assessment' ? keyValue(column, type, GYM_B, ONLY_GYM_B) : keyValue(column, type, GYM_B, ONLY_GYM_B, true));

  test('accepts this gym\'s, and no id at all', async () => {
    await expect(assertRecordsOfGym(GYM_A, what, own(), 'field')).resolves.toBeUndefined();
    await expect(assertRecordsOfGym(GYM_A, what, [null, undefined, ''], 'field')).resolves.toBeUndefined();
    // The id refused below is real: the gym that holds it may name it.
    await expect(assertRecordsOfGym(GYM_B, what, [theirs()], 'field')).resolves.toBeUndefined();
  });

  test('refuses another gym\'s, one nobody holds, and a list with one of either, in the same words', async () => {
    const said = `field must name ${what} of this gym.`;
    for (const ids of [[theirs()], ['nobody'], [...own(), theirs()], [...own(), 'nobody']]) {
      await expect(assertRecordsOfGym(GYM_A, what, ids, 'field')).rejects.toMatchObject({ ...refused, message: said });
    }
  });
});

test('refuses what is not a list of ids, a list inside the list included', async () => {
  const own = keyValue('activity_id', 'text', GYM_A);
  for (const sent of [own, { id: own }, [[own, 'nobody']], [7]]) {
    await expect(assertRecordsOfGym(GYM_A, 'an activity', sent as unknown as string[], 'field')).rejects.toMatchObject({ ...refused, message: 'field must be a list of ids.' });
  }
});

describe('what must never be lost to a bad link', () => {
  const activity = (extra: number) => keyValue('activity_id', 'text', GYM_A, extra);
  const onlyTheirs = (column: string) => keyValue(column, 'text', GYM_B, ONLY_GYM_B, true);
  const send = async (file: string, body: Record<string, unknown>) => {
    const { POST } = await import(`@/app/api/pilot/${file}/route`) as { POST: Handler };
    const answer = await call(POST, { id: '', path: `/api/pilot/${file}`, file: '' }, 'coach', GYM_A, { method: 'POST', body });
    return { status: Number(answer.slice(0, 3)), said: JSON.parse(answer.slice(4)) as Record<string, Record<string, unknown>> };
  };

  test('keeps the athlete\'s own activity, and one on a flag about no athlete', async () => {
    expect(await activityOfGym(GYM_A, activity(0), ATHLETE)).toBe(activity(0));
    expect(await activityOfGym(GYM_A, activity(1), null)).toBe(activity(1));
    expect(await activityOfGym(GYM_A, null, ATHLETE)).toBeNull();
  });

  test('drops another child\'s activity, and another gym\'s', async () => {
    expect(await activityOfGym(GYM_A, activity(1), ATHLETE)).toBeNull();
    expect(await activityOfGym(GYM_A, onlyTheirs('activity_id'), ATHLETE)).toBeNull();
    expect(await activityOfGym(GYM_B, onlyTheirs('activity_id'), ATHLETE)).toBe(onlyTheirs('activity_id'));
  });

  test('keeps this gym\'s standard and drops another gym\'s', async () => {
    expect(await standardOfGym(GYM_A, keyValue('standard_id', 'text', GYM_A))).toBe(keyValue('standard_id', 'text', GYM_A));
    expect(await standardOfGym(GYM_A, onlyTheirs('standard_id'))).toBeNull();
    expect(await standardOfGym(GYM_B, onlyTheirs('standard_id'))).toBe(onlyTheirs('standard_id'));
  });

  test('a concern with a bad standard is filed without it, and the answer says so', async () => {
    const { status, said } = await send('coach/behavior-standards', {
      action: 'raise_concern', athlete_id: ATHLETE, reason: 'Ignored a stop call.', severity: 'critical', standard_id: onlyTheirs('standard_id'),
    });
    expect(status).toBe(200);
    expect(said.item.dropped).toEqual(['standard_id']);
    const [filed] = (await db.query('select source_id, severity, metadata from pilot.safety_escalations where escalation_id = $1', [said.item.escalation_id])).rows;
    expect(filed).toMatchObject({ source_id: null, severity: 'critical', metadata: { standard_id: null } });
  });

  test('a safety flag with a bad activity is raised without it, and the answer says so', async () => {
    const flag = { athlete_id: ATHLETE, flag_class: 'system_guidance', flag_code: 'load_spike', trigger_detail: 'Seen on the floor.' };
    const bad = await send('safety-flags', { ...flag, source_activity_id: activity(1) });
    expect(bad).toMatchObject({ status: 201, said: { flag: { source_activity_id: null }, dropped: ['source_activity_id'] } });
    const good = await send('safety-flags', { ...flag, source_activity_id: activity(0) });
    expect(good).toMatchObject({ status: 201, said: { flag: { source_activity_id: activity(0) } } });
    expect(good.said).not.toHaveProperty('dropped');
  });

  test('a medical restriction with another gym\'s incident is recorded without it, says so, and answers a retry the same', async () => {
    const [ours, theirs] = [keyValue('incident_id', 'uuid', GYM_A), keyValue('incident_id', 'uuid', GYM_B, ONLY_GYM_B)];
    // Both are real, each in its own gym only.
    expect([await incidentOfGym(GYM_A, ours), await incidentOfGym(GYM_B, theirs)]).toEqual([ours, theirs]);
    expect(await incidentOfGym(GYM_A, theirs)).toBeNull();
    const stop = {
      action: 'record', athlete_id: ATHLETE, source: 'ringside_affidavit', loss_of_consciousness: 'none', start_date: gymDay(), minimum_end_date: gymDay(864e5 * 30), note: 'Stopped.',
    };
    const held = async () => (await db.query('select 1 from pilot.medical_restrictions where organization_id = $1', [GYM_A])).rowCount!;
    const before = await held();
    for (const bad of [theirs, 'words, not an incident']) {
      const entry = { ...stop, linked_incident_id: bad, request_key: randomUUID() };
      const first = await send('coach/medical-restrictions', entry);
      expect(first).toMatchObject({ status: 201, said: { restriction: { linked_incident_id: null }, dropped: ['linked_incident_id'] } });
      const again = await send('coach/medical-restrictions', entry);
      expect(again).toMatchObject({ status: 201, said: { replayed: true, dropped: ['linked_incident_id'], restriction: { restriction_id: first.said.restriction.restriction_id } } });
    }
    expect(await held()).toBe(before + 2);
    const good = await send('coach/medical-restrictions', { ...stop, linked_incident_id: ours });
    expect(good).toMatchObject({ status: 201, said: { restriction: { linked_incident_id: ours } } });
    expect(good.said).not.toHaveProperty('dropped');
  });
});

test('a coach must be homed in the gym or an active member of it', async () => {
  await expect(assertCoachOfGym(GYM_A, 'coach-both', 'field')).resolves.toBeUndefined();
  // Homed in gym A, a member of gym B.
  await expect(assertCoachOfGym(GYM_B, 'coach-both', 'field')).resolves.toBeUndefined();
  await expect(assertCoachOfGym(GYM_B, 'admin-b', 'field')).resolves.toBeUndefined();
  await expect(assertCoachOfGym(GYM_A, 'admin-b', 'field')).rejects.toMatchObject(refused);
  await expect(assertCoachOfGym(GYM_A, 'nobody', 'field')).rejects.toMatchObject(refused);
});

describe('correcting an athlete\'s record', () => {
  const stored = async () => (await db.query(
    `select full_name, to_char(dob, 'YYYY-MM-DD') as dob, weight_class, gym_status, emergency_contact, active_flag, coach_id
       from pilot.athletes where organization_id = $1 and athlete_id = $2`, [GYM_A, ATHLETE],
  )).rows[0];
  const correct = async (change: Record<string, unknown>) => {
    const { POST } = await import('@/app/api/pilot/athletes/update/route') as unknown as { POST: Handler };
    const opened = await stored();
    return call(POST, { id: '', path: '/api/pilot/athletes/update', file: '' }, 'organization_admin', GYM_A, {
      method: 'POST', body: { ...opened, athlete_id: ATHLETE, ...change, opened },
    });
  };

  test('refuses a coach of another gym and changes nothing', async () => {
    const before = await stored();
    expect(await correct({ coach_id: 'admin-b' })).toMatch(/^400 .*coach_id must name someone in this gym/);
    expect(await stored()).toEqual(before);
  });

  test('takes a coach of this gym', async () => {
    expect(await correct({ coach_id: 'admin-a' })).toMatch(/^200 /);
    expect((await stored()).coach_id).toBe('admin-a');
  });

  test('still takes another correction when the coach on file has left', async () => {
    await db.query(`update pilot.athletes set coach_id = 'admin-b' where organization_id = $1 and athlete_id = $2`, [GYM_A, ATHLETE]);
    expect(await correct({ weight_class: '106' })).toMatch(/^200 /);
    expect(await stored()).toMatchObject({ weight_class: '106', coach_id: 'admin-b' });
  });
});
