import { coachDisplayNameFor } from '@/src/shared/coachDisplayName';

import { withWriterNames } from './coachWriterNames';

type Row = { id: string; written_by: 'athlete' | 'staff' };
const row = (id: string, written_by: 'athlete' | 'staff'): Row => ({ id, written_by });

describe('withWriterNames (the coach readers\' writer name)', () => {
  test('a row the athlete wrote has no name; a staff row is named by the lookup, once per distinct account, in the asking organization', async () => {
    const nameOf = jest.fn(async (organizationId: string, accountId: string) => `${accountId}@${organizationId}`);
    const rows = [row('a', 'athlete'), row('b', 'staff'), row('c', 'staff'), row('d', 'staff')];
    const writers = new Map<string, string | null>([['a', 'acct-athlete'], ['b', 'acct-1'], ['c', 'acct-1'], ['d', 'acct-2']]);
    const named = await withWriterNames('org-1', rows, (r) => r.id, writers, nameOf);
    expect(named.map((r) => r.written_by_name)).toEqual([null, 'acct-1@org-1', 'acct-1@org-1', 'acct-2@org-1']);
    expect(nameOf).toHaveBeenCalledTimes(2);
  });

  test('the response rows never gain an account id: only written_by_name is added', async () => {
    const [named] = await withWriterNames('org-1', [row('b', 'staff')], (r) => r.id, new Map([['b', 'acct-secret']]), async () => 'Coach Jordan');
    expect(Object.keys(named).sort()).toEqual(['id', 'written_by', 'written_by_name']);
    expect(JSON.stringify(named)).not.toContain('acct-secret');
  });

  test('a staff row whose writer cannot be found reads exactly what coachDisplayNameFor gives for nobody, which is "Your coach" (no email, no id), without a lookup', async () => {
    const nameOf = jest.fn(async () => 'never');
    const named = await withWriterNames('org-1', [row('b', 'staff'), row('c', 'staff')], (r) => r.id, new Map<string, string | null>([['b', null]]), nameOf);
    expect(named.map((r) => r.written_by_name)).toEqual([coachDisplayNameFor(undefined, undefined), coachDisplayNameFor(undefined, undefined)]);
    expect(named[0].written_by_name).toBe('Your coach');
    expect(nameOf).not.toHaveBeenCalled();
  });
});
