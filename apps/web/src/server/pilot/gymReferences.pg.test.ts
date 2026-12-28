// The checks that keep one gym's record from naming another's (gymReferences.ts),
// on the two-gym database the isolation suites use (src/testing/twoGyms.ts).
// gymWriteIsolation.pg.test.ts proves the routes call them. This proves what they
// accept and refuse, and the two things that suite does not reach: another child
// of the SAME gym, and a change of coach on the athlete update route.
//
// Test data only. It NEVER connects to production or staging.

import type { Client } from 'pg';

import {
  ATHLETE, GYM_A, GYM_B, ONLY_GYM_B, call, keyValue, startTwoGyms, stopTwoGyms, type DropRule, type Handler,
} from '@/src/testing/twoGyms';

import { assertActivityOfAthlete, assertCoachOfGym, assertRecordsOfGym } from './gymReferences';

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

describe('naming the activity a safety flag came from', () => {
  const activity = (extra: number) => keyValue('activity_id', 'text', GYM_A, extra);

  test('accepts the athlete\'s own, a flag about no athlete, and none', async () => {
    await expect(assertActivityOfAthlete(GYM_A, activity(0), ATHLETE, 'field')).resolves.toBeUndefined();
    await expect(assertActivityOfAthlete(GYM_A, activity(1), null, 'field')).resolves.toBeUndefined();
    await expect(assertActivityOfAthlete(GYM_A, null, ATHLETE, 'field')).resolves.toBeUndefined();
  });

  test('refuses another child\'s, and another gym\'s', async () => {
    await expect(assertActivityOfAthlete(GYM_A, activity(1), ATHLETE, 'field')).rejects.toMatchObject(refused);
    await expect(assertActivityOfAthlete(GYM_A, keyValue('activity_id', 'text', GYM_B, ONLY_GYM_B, true), ATHLETE, 'field')).rejects.toMatchObject(refused);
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
