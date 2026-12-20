import { withoutSparringAccountIds, withoutWriterAccountIds } from './withoutWriterAccountIds';

describe('withoutWriterAccountIds', () => {
  it('removes the three writer account ids and keeps everything else, the role included', () => {
    const row = {
      id: 'r1', set_by_account_id: 'a', set_by_role: 'coach', ended_by_account_id: 'b', confirmed_by_account_id: 'c',
      voided_by_account_id: 'd', set_by_name: 'Coach A', note: null,
    };
    expect(withoutWriterAccountIds(row)).toEqual({ id: 'r1', set_by_role: 'coach', voided_by_account_id: 'd', set_by_name: 'Coach A', note: null });
  });

  it('does not change the row it was given', () => {
    const row = { set_by_account_id: 'a', n: 1 };
    withoutWriterAccountIds(row);
    expect(row).toEqual({ set_by_account_id: 'a', n: 1 });
  });

  it('leaves a row with none of those keys as it was', () => {
    expect(withoutWriterAccountIds({ a: 1 })).toEqual({ a: 1 });
  });
});

describe('withoutSparringAccountIds', () => {
  it('removes who voided an entry and who supervised it, and keeps the role, the date and the reason', () => {
    const row = {
      exposure_id: 'e1', supervising_coach_account_id: 'a', voided_by_account_id: 'b', voided_by_role: 'organization_admin',
      voided_at: '2026-10-02T10:00:00.000Z', void_reason: 'Wrong member', set_by_account_id: 'c',
    };
    expect(withoutSparringAccountIds(row)).toEqual({
      exposure_id: 'e1', voided_by_role: 'organization_admin', voided_at: '2026-10-02T10:00:00.000Z', void_reason: 'Wrong member', set_by_account_id: 'c',
    });
    expect(row.supervising_coach_account_id).toBe('a');
  });
});
